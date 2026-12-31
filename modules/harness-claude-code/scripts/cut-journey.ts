import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate, WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Clock, DateTime, Effect, FileSystem, Redacted } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { followUntil, hostProgram, turnEnded, wholeOf } from "./host-program.ts";
import { cheapPicks } from "./journey.ts";
import {
  awaitGone,
  claudeProcesses,
  eachOnce,
  isClaudeCodeItself,
  stillRunning,
} from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

const markerFile = "redo-marker.txt";

const firstMessage = "Remember the code word lantern. Reply with the single word ok.";

const cutTask = `Use the Bash tool once to run the command \`echo redone >> ${markerFile}\`. Then write a 1500-word essay on the history of version control.`;

const afterTheCut =
  "Do not use any tool. In one short sentence: what was the code word, and what was the last thing I asked you to do before this message?";

export interface CutJourneyOptions {
  /** When the task's Turn is cut: once Claude Code took its message, or once its answer streams. */
  readonly when: "early" | "streaming";
  /** How: the Host's own stop, or killing the Host's process. */
  readonly how: "stop" | "kill";
}

export interface CutJourneyResult {
  readonly when: CutJourneyOptions["when"];
  /** The Session as the Host that started again held it, before the next message. */
  readonly cut: WholeSession | undefined;
  /** The Session once the next message's Turn ended. */
  readonly after: WholeSession | undefined;
  /** When the Turn was cut, in milliseconds since 1970. */
  readonly cutAt: number;
  /** The `claude` processes seen as the Turn was cut, and what else a Host to be killed had started. */
  readonly runningAtCut: ReadonlyArray<ProcessIdentity>;
  /** Of those, the ones still running a while after the cut. */
  readonly leftAfterCut: ReadonlyArray<ProcessIdentity>;
  /** The lines of the marker file once the next Turn ended: one for each run of the tool call. */
  readonly markerLines: number;
  /** Any `claude` process still below this one after the last Host stopped. */
  readonly leftAtTheEnd: ReadonlyArray<ProcessIdentity>;
}

const cutDue =
  (message: SessionItemId, when: CutJourneyOptions["when"]) =>
  (updates: ReadonlyArray<SessionUpdate>): boolean => {
    const { items } = heldOf(updates);
    const sent = items.get(message);
    if (when === "early") {
      return (sent?.rawId ?? null) !== null;
    }
    return [...items.values()].some(
      (item) =>
        item.turnId === sent?.turnId && item.content._tag === "AnswerText" && item.closing === null,
    );
  };

/**
 * Runs the journey of a Turn cut by the Host's stop or by killing the Host's process, and of
 * the Turn after it, against the real Claude Code, for the live check. It runs on real time
 * and spends the user's usage.
 */
export const liveCutJourney = Effect.fn("liveCutJourney")(function* (
  sdk: AgentSdk,
  options: CutJourneyOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const hostHere = startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk })],
  });

  const cutting = yield* Effect.scoped(
    Effect.gen(function* () {
      const { outlivedIt, captureBelowIt, url } =
        options.how === "stop"
          ? { url: (yield* hostHere).url, captureBelowIt: claudeProcesses, outlivedIt: () => [] }
          : yield* hostProgram(dataFolder, access);
      const client = yield* connectToHost({ url, access });
      yield* client.ChangeBenchSettings({ continueCutTurns: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const session = yield* client.StartSession({ projectId: project.id });
      yield* client.ChangeSessionSettings({ sessionId: session.id, picks: cheapPicks });
      const first = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId: session.id, itemId: first, text: firstMessage });
      yield* followUntil(client, session.id, turnEnded(first));
      const task = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId: session.id, itemId: task, text: cutTask });
      yield* followUntil(client, session.id, cutDue(task, options.when));
      return {
        sessionId: session.id,
        outlivedIt,
        runningAtCut: captureBelowIt(),
        cutAt: yield* Clock.currentTimeMillis,
      };
    }),
  );
  const { cutAt } = cutting;
  const leftAfterCut = eachOnce([
    ...cutting.outlivedIt(),
    ...(yield* awaitGone(cutting.runningAtCut)),
  ]);

  const { after, cut } = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* hostHere;
      const client = yield* connectToHost({ url: host.url, access });
      const cut = yield* wholeOf(client, cutting.sessionId);
      const next = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId: cutting.sessionId, itemId: next, text: afterTheCut });
      yield* followUntil(client, cutting.sessionId, turnEnded(next));
      return { cut, after: yield* wholeOf(client, cutting.sessionId) };
    }),
  );
  const marker = join(workingFolder, markerFile);
  return {
    when: options.when,
    cut,
    after,
    cutAt,
    runningAtCut: cutting.runningAtCut,
    leftAfterCut,
    markerLines: existsSync(marker)
      ? readFileSync(marker, "utf8")
          .split("\n")
          .filter((line) => line.length > 0).length
      : 0,
    leftAtTheEnd: eachOnce([...stillRunning(cutting.runningAtCut), ...claudeProcesses()]),
  } satisfies CutJourneyResult;
}, Effect.provide(NodeFileSystem.layer));

const millisOf = (date: DateTime.Utc | undefined): number =>
  date === undefined ? Number.NaN : DateTime.toEpochMillis(date);

type Check = readonly [string, boolean];

const cutTurnChecks = (result: CutJourneyResult): ReadonlyArray<Check> => {
  const cutTurn = result.cut?.turns[1];
  const endedAt = millisOf(cutTurn?.end?.at);
  const cutAnswers = (result.cut?.items ?? []).filter(
    (item) => item.turnId === cutTurn?.id && item.content._tag === "AnswerText",
  );
  const boundary: Check =
    result.when === "early"
      ? [
          "the Turn was cut before Claude Code answered: it holds no answer",
          cutTurn !== undefined && cutAnswers.length === 0,
        ]
      : [
          "the Turn was cut while its answer streamed: it holds the answer cut short",
          cutAnswers.length > 0 && cutAnswers.every((item) => item.closing !== "completed"),
        ];
  return [
    boundary,
    [
      "a Claude Code process ran when the Turn was cut",
      result.runningAtCut.some(isClaudeCodeItself),
    ],
    [
      "no Claude Code process of the cut Turn is left a while after the cut",
      result.leftAfterCut.length === 0,
    ],
    [
      "at the next start the cut Turn is ended as cut by DM Bench",
      cutTurn?.end?.reason === "hostStopped",
    ],
    [
      "the cut Turn ends where its last activity was saved, within seconds of the cut",
      endedAt >= millisOf(cutTurn?.startedAt) && Math.abs(endedAt - result.cutAt) < 15_000,
    ],
  ];
};

const nextTurnChecks = (result: CutJourneyResult): ReadonlyArray<Check> => {
  const cutTurn = result.cut?.turns[1];
  const next = result.after?.turns[2];
  const nextItems = (result.after?.items ?? []).filter((item) => item.turnId === next?.id);
  const answer = nextItems
    .flatMap((item) => (item.content._tag === "AnswerText" ? [item.content.text] : []))
    .join("\n");
  return [
    ["the next message's Turn ended as completed", next?.end?.reason === "completed"],
    [
      "it went on in the same Harness Conversation and remembered the first message",
      typeof cutTurn?.conversation.conversationId === "string" &&
        next?.conversation.conversationId === cutTurn.conversation.conversationId &&
        answer.toLowerCase().includes("lantern"),
    ],
    [
      `Claude Code did not do the cut task again: no tool ran in the next Turn, the task's tool call ran at most once (${result.markerLines}), and the next answer is short (${answer.length} characters)`,
      nextItems.every((item) => item.content._tag !== "ToolCall") &&
        result.markerLines <= 1 &&
        answer.length > 0 &&
        answer.length < 600,
    ],
    ["no Claude Code process is left at the end", result.leftAtTheEnd.length === 0],
  ];
};

/**
 * What the live check asks of a cut journey: the Turn was cut where meant, ended as cut where its
 * last activity was saved, with no Claude Code process left; the next Turn completes on the same
 * Harness Conversation, remembers the first message, and does not redo the cut work.
 */
export const cutChecks = (result: CutJourneyResult): ReadonlyArray<Check> => [
  ...cutTurnChecks(result),
  ...nextTurnChecks(result),
];

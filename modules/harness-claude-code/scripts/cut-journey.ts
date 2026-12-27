/**
 * The journey of a Turn cut by the Host, against the real Claude Code, for the live check: a
 * Host on a throwaway Data Folder, a Project for an empty scratch folder and a Session on Full
 * access, a first message that Claude Code answers, then a task that runs a tool and writes
 * at length, which is cut early (once Claude Code took the message, while it still thinks) or
 * while its answer streams; cut either by the Host's own stop, with the Host in this process,
 * or by killing the Host's process, the Host program started as the Shell starts it. Then a
 * Host starts again on the same Data Folder, the journey reads the Session as it holds it and
 * sends a next message, which asks what came before, and follows it until its Turn ends. It
 * runs on real time and spends the user's usage.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate, WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Clock, Data, DateTime, Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { heldOf } from "./journey-steps.ts";
import { awaitGone, claudeProcesses, stillRunning } from "./processes.ts";

/** The file the cut task's tool call appends a line to, once each time it runs. */
const markerFile = "redo-marker.txt";

// A first message Claude Code answers, so that the Session has a place to resume at.
const firstMessage = "Remember the code word lantern. Reply with the single word ok.";

/** The task that is cut: a tool call that leaves a mark, then a long answer. */
const cutTask = `Use the Bash tool once to run the command \`echo redone >> ${markerFile}\`. Then write a 1500-word essay on the history of version control.`;

/** The message after the cut, which asks what came before without asking for any work. */
const afterTheCut =
  "Do not use any tool. In one short sentence: what was the code word, and what was the last thing I asked you to do before this message?";

class HostProgramFailed extends Data.TaggedError("HostProgramFailed")<{
  readonly message: string;
}> {}

export interface CutJourneyOptions {
  /** When the task's Turn is cut: once Claude Code took its message, or once its answer streams. */
  readonly when: "early" | "streaming";
  /** How: the Host's own stop, or killing the Host's process. */
  readonly how: "stop" | "kill";
}

export interface CutJourneyResult {
  /** When the task's Turn was cut. */
  readonly when: CutJourneyOptions["when"];
  /** The Session as the Host that started again held it, before the next message. */
  readonly cut: WholeSession | undefined;
  /** The Session once the next message's Turn ended. */
  readonly after: WholeSession | undefined;
  /** When the Turn was cut, in milliseconds since 1970. */
  readonly cutAt: number;
  /** The `claude` processes seen as the Turn was cut. */
  readonly runningAtCut: ReadonlyArray<string>;
  /** Of those, the ones still running a while after the cut. */
  readonly leftAfterCut: ReadonlyArray<string>;
  /** The lines of the marker file once the next Turn ended: one for each run of the tool call. */
  readonly markerLines: number;
  /** Any `claude` process still below this one after the last Host stopped. */
  readonly leftAtTheEnd: ReadonlyArray<string>;
}

// Follows the Session until `done` holds for what it received, or three minutes are up.
const followUntil = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  done: (updates: ReadonlyArray<SessionUpdate>) => boolean,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  yield* Effect.gen(function* () {
    while (!done(updates)) {
      updates.push(yield* Queue.take(received));
    }
  }).pipe(Effect.timeout("3 minutes"));
  return updates;
});

const turnEnded = (turnOf: SessionItemId) => (updates: ReadonlyArray<SessionUpdate>) => {
  const { items, turns } = heldOf(updates);
  const turnId = items.get(turnOf)?.turnId;
  return turnId !== undefined && turnId !== null && (turns.get(turnId)?.end ?? null) !== null;
};

// Whether the Turn of the message is due to be cut.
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

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) =>
      Option.isSome(head) && head.value._tag === "WholeSession" ? head.value : undefined,
    ),
  );

// Kills the process and waits until it has ended, a limited time only; a process that did not
// end in that time stops the journey, which reads the Data Folder again only once its Host
// is gone.
const killed = (child: ChildProcess) =>
  Effect.callback<void>((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(Effect.void);
      return;
    }
    const onExit = () => resume(Effect.void);
    child.once("exit", onExit);
    child.kill("SIGKILL");
    return Effect.sync(() => child.off("exit", onExit));
  }).pipe(
    Effect.timeoutOption("10 seconds"),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error(`The Host program ${child.pid} did not end.`)),
        onSome: () => Effect.void,
      }),
    ),
  );

// The address the Host program gives out, or its end before it gave one out.
const addressOf = (child: ChildProcess) =>
  Effect.callback<string, HostProgramFailed>((resume) => {
    let told = "";
    const onData = (chunk: Buffer) => {
      told += chunk.toString();
      const url = /listening on (ws:\/\/\S+)\r?\n/u.exec(told)?.[1];
      if (url !== undefined) {
        resume(Effect.succeed(url));
      }
    };
    const onEnd = (code: number | null) =>
      resume(Effect.fail(new HostProgramFailed({ message: `The Host ended with ${code}.` })));
    const onError = (error: Error) =>
      resume(Effect.fail(new HostProgramFailed({ message: error.message })));
    child.stdout?.on("data", onData);
    child.once("exit", onEnd);
    child.once("error", onError);
    return Effect.sync(() => {
      child.stdout?.off("data", onData);
      child.off("exit", onEnd);
      child.off("error", onError);
    });
  });

// The Host program, started as the Shell starts it, with its standard input on a pipe, tracked
// from its start and killed, with the journey waiting until it has ended, when the scope
// closes; its address once it gave it out, within a minute.
const hostProgram = Effect.fnUntraced(function* (
  dataFolder: string,
  access: Redacted.Redacted<string>,
) {
  const program = join(import.meta.dirname, "../../../programs/host/src/main.ts");
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(
        process.execPath,
        [program, "--port", "0", "--data-folder", dataFolder, "--stop-when-input-ends"],
        {
          env: { ...process.env, DM_BENCH_HOST_ACCESS: Redacted.value(access) },
          stdio: ["pipe", "pipe", "inherit"],
        },
      ),
    ),
    killed,
  );
  return yield* addressOf(child).pipe(
    Effect.timeoutOption("1 minute"),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new HostProgramFailed({ message: "The Host gave out no address in time." })),
        onSome: Effect.succeed,
      }),
    ),
  );
});

/**
 * Runs the journey against the Harness behind `sdk`, which the Host in this process uses; the
 * Host program uses the user's installed Claude Code itself.
 */
export const liveCutJourney = Effect.fn("liveCutJourney")(function* (
  sdk: AgentSdk,
  options: CutJourneyOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const hostHere = startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk })],
  });

  // The first Host's scope closes at the cut: the Host's own stop, or its process killed.
  const cutting = yield* Effect.scoped(
    Effect.gen(function* () {
      const url =
        options.how === "stop" ? (yield* hostHere).url : yield* hostProgram(dataFolder, access);
      const client = yield* connectToHost({ url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const session = yield* client.StartSession({ projectId: project.id });
      const first = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId: session.id, itemId: first, text: firstMessage });
      yield* followUntil(client, session.id, turnEnded(first));
      const task = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId: session.id, itemId: task, text: cutTask });
      yield* followUntil(client, session.id, cutDue(task, options.when));
      return {
        sessionId: session.id,
        runningAtCut: claudeProcesses(),
        cutAt: yield* Clock.currentTimeMillis,
      };
    }),
  );
  const { cutAt } = cutting;
  const leftAfterCut = yield* awaitGone(cutting.runningAtCut);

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
    leftAtTheEnd: [...new Set([...stillRunning(cutting.runningAtCut), ...claudeProcesses()])],
  } satisfies CutJourneyResult;
}, Effect.provide(NodeFileSystem.layer));

const millisOf = (date: DateTime.Utc | undefined): number =>
  date === undefined ? Number.NaN : DateTime.toEpochMillis(date);

type Check = readonly [string, boolean];

// The cut Turn: cut where it was meant to be, its Claude Code gone, and ended as cut where its
// last activity was saved.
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
    ["a Claude Code process ran when the Turn was cut", result.runningAtCut.length > 0],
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

// The next message's Turn: completed in the same conversation, remembering the first message,
// and doing nothing of the cut task again.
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
 * What the live check asks of a cut journey: the cut Turn was cut where it was meant to be, is
 * ended as cut where its last activity was saved, and no Claude Code process of it is left;
 * the next message's Turn completes on the same Harness Conversation, remembers the first
 * message, and neither runs a tool nor writes at length again, so that the cut work is not done
 * again.
 */
export const cutChecks = (result: CutJourneyResult): ReadonlyArray<Check> => [
  ...cutTurnChecks(result),
  ...nextTurnChecks(result),
];

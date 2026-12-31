import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { QueuedMessageId, SessionItemId } from "@dm-bench/core/shapes";
import type { WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Exit, FileSystem, Redacted } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { followUntil, hostProgram, turnEnded, untilWhole, wholeOf } from "./host-program.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { cheapPicks } from "./journey.ts";
import { awaitGone, claudeProcesses, turnProcesses } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";
import { userEntriesOf } from "./sent-again-journey.ts";

const firstMessage = "Reply with the single word ok.";
const longTask = "Do not use any tool. Write a 1500-word essay on the history of version control.";
export const queuedMessage = "Reply with the single word lantern.";

const lookedAtFor = "15 seconds";

type UserEntries = Effect.Success<ReturnType<typeof userEntriesOf>>;

export interface QueueAfterAKill {
  /** The id the Host's process had from its start, by which it was killed. */
  readonly pid: number | undefined;
  readonly queuedAs: QueuedMessageId;
  /** The Session just before the Host was killed: its second Turn runs and the message waits, not held. */
  readonly before: WholeSession;
  /** Whether the next Host was seen to hold the queue with the message. */
  readonly foundHeld: boolean;
  /** The Session a while after that. */
  readonly after: WholeSession | undefined;
  /** What ran below the Host once the message waited, as captured before the last capture at the kill itself. */
  readonly runningAtTheKill: ReadonlyArray<ProcessIdentity>;
  /**
   * What the killed Host had started that was seen a while after, also where it was then killed; all that
   * was captured below the Host where that look failed, some of which may have ended.
   */
  readonly leftAfterTheKill: ReadonlyArray<ProcessIdentity>;
  /** The user's messages in Claude Code's conversations, after the kill and once the next Host ran. */
  readonly entries: { readonly before: UserEntries; readonly after: UserEntries };
  /** How many queries for a Turn the next Host started. */
  readonly queries: number;
  /** The Claude Code processes for a Turn that ran beside the next Host. */
  readonly turnProcesses: ReadonlyArray<ProcessIdentity>;
  readonly leftAtTheEnd: ReadonlyArray<ProcessIdentity>;
}

/** Whether the message alone waits in the Session's queue, held or not. */
export const waitsAlone = (
  { queue: { held, messages } }: WholeSession,
  id: QueuedMessageId,
  heldOrNot: boolean,
): boolean =>
  held === heldOrNot &&
  messages.length === 1 &&
  messages.every((message) => message.id === id && message.text === queuedMessage);

const turnRuns = ({ items, turns }: WholeSession, startedBy: SessionItemId): boolean => {
  const turnId = items.find(({ id }) => id === startedBy)?.turnId;
  return turns.some(({ end, id }) => id === turnId && end === null);
};

const countingQueries = (sdk: AgentSdk) => {
  const started = { queries: 0 };
  const counting: AgentSdk = {
    ...sdk,
    query: (params) => {
      started.queries += 1;
      return sdk.query(params);
    },
  };
  return { sdk: counting, started };
};

/**
 * Kills a Host, by the id its process had from its start, while Claude Code's answer streams and
 * a Queued Message waits, then starts another on the same Data Folder and looks what it does for a
 * while. It runs on real time and spends the user's usage.
 */
export const liveQueueAfterAKill = Effect.fn("liveQueueAfterAKill")(function* (sdk: AgentSdk) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const conversations = conversationsFolderOf(workingFolder);
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const itemId = SessionItemId.make(randomUUID());
  const queuedAs = QueuedMessageId.make(itemId);

  const killed = yield* Effect.scoped(
    Effect.gen(function* () {
      const { outlivedIt, pid, captureBelowIt, url } = yield* hostProgram(dataFolder, access);
      const client = yield* connectToHost({ url, access });
      yield* client.ChangeBenchSettings({ projectTrust: false, continueCutTurns: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      yield* awaitStartUp(client, sessionId);
      yield* client.ChangeSessionSettings({ sessionId, picks: cheapPicks });
      const first = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId, itemId: first, text: firstMessage });
      yield* followUntil(client, sessionId, turnEnded(first));
      const task = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId, itemId: task, text: longTask });
      yield* followUntil(client, sessionId, (updates) =>
        [...heldOf(updates).items.values()].some(
          ({ closing, content }) => content._tag === "AnswerText" && closing === null,
        ),
      );
      yield* client.SendMessage({ sessionId, itemId, text: queuedMessage, queue: true });
      const before = yield* untilWhole(
        client,
        sessionId,
        (whole) => turnRuns(whole, task) && waitsAlone(whole, queuedAs, false),
      );
      return { pid, sessionId, before, outlivedIt, runningAtTheKill: captureBelowIt() };
    }),
  );
  const leftAfterTheKill = killed.outlivedIt();
  const entriesBefore = yield* userEntriesOf(conversations);

  const counting = countingQueries(sdk);
  const seen = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk: counting.sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      const found = yield* untilWhole(client, killed.sessionId, (whole) =>
        waitsAlone(whole, queuedAs, true),
      ).pipe(Effect.exit);
      yield* Effect.sleep(lookedAtFor);
      return {
        foundHeld: Exit.isSuccess(found),
        after: yield* wholeOf(client, killed.sessionId).pipe(Effect.timeout("10 seconds")),
        turnProcesses: turnProcesses(),
      };
    }),
  );
  const { before, pid, runningAtTheKill } = killed;
  return {
    before,
    pid,
    runningAtTheKill,
    ...seen,
    queuedAs,
    leftAfterTheKill,
    entries: { before: entriesBefore, after: yield* userEntriesOf(conversations) },
    queries: counting.started.queries,
    leftAtTheEnd: yield* awaitGone(claudeProcesses()),
  } satisfies QueueAfterAKill;
}, Effect.provide(NodeFileSystem.layer));

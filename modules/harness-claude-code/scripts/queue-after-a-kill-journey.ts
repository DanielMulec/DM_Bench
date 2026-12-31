import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Redacted } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { followUntil, hostProgram, turnEnded, wholeOf } from "./host-program.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { cheapPicks } from "./journey.ts";
import { awaitGone, claudeProcesses, turnProcesses } from "./processes.ts";
import { userEntriesOf } from "./sent-again-journey.ts";

const firstMessage = "Reply with the single word ok.";
const longTask = "Do not use any tool. Write a 1500-word essay on the history of version control.";
export const queuedMessage = "Reply with the single word lantern.";

const lookedAtFor = "15 seconds";

type UserEntries = Effect.Success<ReturnType<typeof userEntriesOf>>;

export interface QueueAfterAKill {
  /** The id the Host's process had from its start, by which it was killed. */
  readonly pid: number | undefined;
  readonly queuedAs: SessionItemId;
  /** The Session just before the Host was killed. */
  readonly before: WholeSession | undefined;
  /** The Session a while after the next Host started. */
  readonly after: WholeSession | undefined;
  readonly runningAtTheKill: ReadonlyArray<string>;
  readonly leftAfterTheKill: ReadonlyArray<string>;
  /** The user's messages in Claude Code's conversations, after the kill and once the next Host ran. */
  readonly entries: { readonly before: UserEntries; readonly after: UserEntries };
  /** How many queries for a Turn the next Host started. */
  readonly queries: number;
  /** The Claude Code processes for a Turn that ran beside the next Host. */
  readonly turnProcesses: ReadonlyArray<string>;
  readonly leftAtTheEnd: ReadonlyArray<string>;
}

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
  const queuedAs = SessionItemId.make(randomUUID());

  const killed = yield* Effect.scoped(
    Effect.gen(function* () {
      const { pid, url } = yield* hostProgram(dataFolder, access);
      const client = yield* connectToHost({ url, access });
      yield* client.ChangeBenchSettings({ projectTrust: false });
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
      yield* client.SendMessage({ sessionId, itemId: queuedAs, text: queuedMessage, queue: true });
      const before = yield* wholeOf(client, sessionId);
      return { pid, sessionId, before, runningAtTheKill: claudeProcesses() };
    }),
  );
  const leftAfterTheKill = yield* awaitGone(killed.runningAtTheKill);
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
      yield* Effect.sleep(lookedAtFor);
      return { after: yield* wholeOf(client, killed.sessionId), turnProcesses: turnProcesses() };
    }),
  );
  return {
    ...killed,
    ...seen,
    queuedAs,
    leftAfterTheKill,
    entries: { before: entriesBefore, after: yield* userEntriesOf(conversations) },
    queries: counting.started.queries,
    leftAtTheEnd: yield* awaitGone(claudeProcesses()),
  } satisfies QueueAfterAKill;
}, Effect.provide(NodeFileSystem.layer));

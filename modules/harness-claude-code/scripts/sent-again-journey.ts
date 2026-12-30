import { linkToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Console, Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { cheapPicks, tellWhatToRemove, watchPlans } from "./journey.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { awaitGone, claudeProcesses } from "./processes.ts";
import {
  isMessageFrame,
  messagesSentBy,
  sentAndAnswered,
  userEntriesIn,
  withinThreeMinutes,
} from "./sent-again-steps.ts";

export const messageSent = "Reply with the single word lighthouse.";
export const connectionsLost = 2;

const losingConnectionsAfterTheMessage = Effect.acquireRelease(
  Effect.sync(() => {
    const native = globalThis.WebSocket;
    const frames: Array<unknown> = [];
    globalThis.WebSocket = class extends native {
      override send(data: Parameters<WebSocket["send"]>[0]) {
        super.send(data);
        if (isMessageFrame(data)) {
          frames.push(data);
          if (frames.length <= connectionsLost) {
            this.close();
          }
        }
      }
    };
    return { native, frames };
  }),
  ({ native }) =>
    Effect.sync(() => {
      globalThis.WebSocket = native;
    }),
).pipe(Effect.map(({ frames }) => frames));

const userEntriesOf = (folder: string) =>
  userEntriesIn(
    (existsSync(folder) ? readdirSync(folder) : [])
      .filter((file) => file.endsWith(".jsonl"))
      .flatMap((file) => readFileSync(join(folder, file), "utf8").split("\n")),
  );

export interface SentAgainResult {
  readonly updates: ReadonlyArray<SessionUpdate>;
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  /** The messages the Client put on its connections, in their order. */
  readonly sent: ReadonlyArray<{
    readonly sessionId: string;
    readonly itemId: string;
    readonly text: string;
  }>;
  /** The user's entries in Claude Code's conversations of the folder. */
  readonly userEntries: ReadonlyArray<{ readonly uuid: string; readonly text: string }>;
  readonly leftAfterStop: ReadonlyArray<string>;
}

/**
 * Sends one message as the Window does, its connection lost twice, with Project Trust off. Tells
 * what it left on the machine once its Host has stopped, also when it fails.
 */
export const liveSentAgain = Effect.fn("liveSentAgain")(function* (sdk: AgentSdk) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const itemId = SessionItemId.make(randomUUID());
  const plansWritten = watchPlans();
  let running: ReadonlyArray<string> = [];
  const outcome = yield* withinThreeMinutes(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          running = claudeProcesses();
        }),
      );
      const watching = (yield* linkToHost({ url: host.url, access })).client;
      yield* watching.ChangeBenchSettings({ projectTrust: false });
      const project = yield* watching.ProjectForFolder({ folder: workingFolder });
      const { id: sessionId } = yield* watching.StartSession({ projectId: project.id });
      yield* awaitStartUp(watching, sessionId);
      yield* watching.ChangeSessionSettings({ sessionId, picks: cheapPicks });
      const received = yield* Queue.unbounded<SessionUpdate>();
      yield* watching.OpenSession({ sessionId }).pipe(
        Stream.runForEach((update) => Queue.offer(received, update)),
        Effect.forkScoped,
      );
      const frames = yield* losingConnectionsAfterTheMessage;
      const { client, connectionOpen } = yield* linkToHost({ url: host.url, access });
      const ask = client.SendMessage({ sessionId, itemId, text: messageSent });
      const updates = yield* sentAndAnswered({ ask, connectionOpen }, received);
      return { sessionId, updates, frames };
    }),
  ).pipe(Effect.exit);
  const leftAfterStop = [...new Set([...(yield* awaitGone(running)), ...claudeProcesses()])];
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  for (const left of leftAfterStop) {
    yield* Console.log(`Left after the Host stopped: ${left}`);
  }
  const { frames, ...seen } = yield* outcome;
  return {
    ...seen,
    itemId,
    sent: yield* messagesSentBy(frames),
    userEntries: yield* userEntriesOf(conversationsFolderOf(workingFolder)),
    leftAfterStop,
  } satisfies SentAgainResult;
}, Effect.provide(NodeFileSystem.layer));

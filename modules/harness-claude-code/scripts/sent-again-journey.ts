import { askAgainOnceBack, linkToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Queue, Redacted, Schema, Stream } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { cheapPicks } from "./journey.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { awaitGone, claudeProcesses } from "./processes.ts";

const message = "Reply with the single word lighthouse.";
export const connectionsLost = 2;

const losingConnectionsAfterTheMessage = Effect.acquireRelease(
  Effect.sync(() => {
    const native = globalThis.WebSocket;
    const seen = { timesSent: 0 };
    globalThis.WebSocket = class extends native {
      override send(data: Parameters<WebSocket["send"]>[0]) {
        super.send(data);
        if (typeof data === "string" && data.includes(message)) {
          seen.timesSent += 1;
          if (seen.timesSent <= connectionsLost) {
            this.close();
          }
        }
      }
    };
    return { native, seen };
  }),
  ({ native }) =>
    Effect.sync(() => {
      globalThis.WebSocket = native;
    }),
).pipe(Effect.map(({ seen }) => seen));

const UserLine = Schema.Struct({
  type: Schema.Literal("user"),
  message: Schema.Struct({ content: Schema.Unknown }),
});
const decodeUserLine = Schema.decodeUnknownOption(Schema.fromJsonString(UserLine));

const timesInConversations = (folder: string): number =>
  (existsSync(folder) ? readdirSync(folder) : [])
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => readFileSync(join(folder, file), "utf8").split("\n"))
    .filter((line) => decodeUserLine(line)._tag === "Some" && line.includes(message)).length;

export interface SentAgainResult {
  readonly updates: ReadonlyArray<SessionUpdate>;
  readonly itemId: SessionItemId;
  readonly timesSent: number;
  /** How many lines of the user's in Claude Code's conversations of the folder hold the message. */
  readonly timesInConversations: number;
  readonly runningBeforeStop: ReadonlyArray<string>;
  readonly leftAfterStop: ReadonlyArray<string>;
}

/** Sends one message as the Window does, its connection lost twice, with Project Trust off. */
export const liveSentAgain = Effect.fn("liveSentAgain")(function* (sdk: AgentSdk) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const itemId = SessionItemId.make(randomUUID());
  const seen = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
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
      const lost = yield* losingConnectionsAfterTheMessage;
      const { client, connectionOpen } = yield* linkToHost({ url: host.url, access });
      yield* askAgainOnceBack({
        ask: client.SendMessage({ sessionId, itemId, text: message }),
        connectionOpen,
      });
      const updates: Array<SessionUpdate> = [];
      const ended = () => {
        const turns = [...heldOf(updates).turns.values()];
        return turns.length > 0 && turns.every((turn) => turn.end !== null);
      };
      yield* Effect.gen(function* () {
        while (!ended()) {
          updates.push(yield* Queue.take(received));
        }
      }).pipe(Effect.timeout("3 minutes"));
      return { updates, timesSent: lost.timesSent, runningBeforeStop: claudeProcesses() };
    }),
  );
  const left = [...(yield* awaitGone(seen.runningBeforeStop)), ...claudeProcesses()];
  return {
    ...seen,
    itemId,
    timesInConversations: timesInConversations(conversationsFolderOf(workingFolder)),
    leftAfterStop: [...new Set(left)],
  } satisfies SentAgainResult;
}, Effect.provide(NodeFileSystem.layer));

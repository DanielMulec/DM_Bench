import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { cheapPicks } from "./journey.ts";
import { claudeProcesses, eachOnce, isClaudeCodeItself, stillRunning } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

export interface SessionsAtOnceResult {
  /** Per Session, each update its stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<ReadonlyArray<SessionUpdate>>;
  /** The `claude` processes, and those they started, when the most ran at once. */
  readonly runningTogether: ReadonlyArray<ProcessIdentity>;
  /** How many of those were Claude Code itself. */
  readonly claudeTogether: number;
  /** The `claude` processes left after the Host stopped. */
  readonly leftAfterStop: ReadonlyArray<ProcessIdentity>;
}

const sendInOneOf = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  messages: ReadonlyArray<string>,
  onUpdate: (turnRuns: boolean) => Effect.Effect<void>,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const turns = () => [...heldOf(updates).turns.values()];
  for (const [index, text] of messages.entries()) {
    yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
    while (turns().filter((turn) => turn.end !== null).length <= index) {
      updates.push(yield* Queue.take(received));
      yield* onUpdate(turns().some((turn) => turn.end === null));
    }
  }
  return updates;
});

/**
 * Runs Turns in several Sessions at once against the Harness behind `sdk`, one Session for
 * each list of messages, and gives up after five minutes. It runs on real time and spends the
 * user's usage.
 */
export const liveSessionsAtOnce = Effect.fn("liveSessionsAtOnce")(function* (
  sdk: AgentSdk,
  messagesOfEach: ReadonlyArray<ReadonlyArray<string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  let runningTogether: ReadonlyArray<ProcessIdentity> = [];
  let seenAtAnyLook: ReadonlyArray<ProcessIdentity> = [];
  const updates = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const sessions = yield* Effect.forEach(messagesOfEach, () =>
        Effect.tap(client.StartSession({ projectId: project.id }), ({ id }) =>
          client.ChangeSessionSettings({ sessionId: id, picks: cheapPicks }),
        ),
      );
      const sessionsRunning = new Set<SessionId>();
      const look = Effect.sync(() => {
        const seen = claudeProcesses();
        seenAtAnyLook = eachOnce([...seenAtAnyLook, ...seen]);
        if (
          sessionsRunning.size === sessions.length &&
          seen.filter(isClaudeCodeItself).length > runningTogether.filter(isClaudeCodeItself).length
        ) {
          runningTogether = seen;
        }
      });
      yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep("200 millis"), look)));
      return yield* Effect.forEach(
        sessions,
        (session, index) =>
          sendInOneOf(client, session.id, messagesOfEach[index] ?? [], (runs) =>
            Effect.sync(() => {
              if (runs) {
                sessionsRunning.add(session.id);
              } else {
                sessionsRunning.delete(session.id);
              }
            }),
          ),
        { concurrency: "unbounded" },
      );
    }).pipe(Effect.timeout("5 minutes")),
  );
  return {
    updates,
    runningTogether,
    claudeTogether: runningTogether.filter(isClaudeCodeItself).length,
    leftAfterStop: eachOnce([...stillRunning(seenAtAnyLook), ...claudeProcesses()]),
  } satisfies SessionsAtOnceResult;
}, Effect.provide(NodeFileSystem.layer));

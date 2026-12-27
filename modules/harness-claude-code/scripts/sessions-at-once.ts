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
import { heldOf } from "./journey-steps.ts";
import { claudeProcesses, isClaudeCodeItself, stillRunning } from "./processes.ts";

export interface SessionsAtOnceResult {
  /** For each Session, every update its stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<ReadonlyArray<SessionUpdate>>;
  /**
   * The `claude` processes, and those they started, seen while a Turn of every Session ran at
   * once: the look that found the most Claude Code processes.
   */
  readonly runningTogether: ReadonlyArray<string>;
  /** How many of those were Claude Code itself. */
  readonly claudeTogether: number;
  /**
   * The processes left after the Host stopped: those seen at any look while the Host ran that
   * still run, wherever they now hang, and any `claude` process still below this one.
   */
  readonly leftAfterStop: ReadonlyArray<string>;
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
 * Runs Turns in several Sessions at once against the Harness behind `sdk`: a Host on a
 * throwaway Data Folder, a Project for an empty scratch folder, one Session in it for each
 * list of messages, and in each Session its messages, one Turn each, all Sessions at once;
 * then the Host stops. It looks at the `claude` processes every 200 milliseconds while the
 * Host runs, and gives up on the run after five minutes.
 */
export const liveSessionsAtOnce = Effect.fn("liveSessionsAtOnce")(function* (
  sdk: AgentSdk,
  messagesOfEach: ReadonlyArray<ReadonlyArray<string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  let runningTogether: ReadonlyArray<string> = [];
  const seenAtAnyLook = new Set<string>();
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
        client.StartSession({ projectId: project.id }),
      );
      const sessionsRunning = new Set<SessionId>();
      const look = Effect.sync(() => {
        const seen = claudeProcesses();
        for (const entry of seen) {
          seenAtAnyLook.add(entry);
        }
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
    leftAfterStop: [...new Set([...stillRunning([...seenAtAnyLook]), ...claudeProcesses()])],
  } satisfies SessionsAtOnceResult;
}, Effect.provide(NodeFileSystem.layer));

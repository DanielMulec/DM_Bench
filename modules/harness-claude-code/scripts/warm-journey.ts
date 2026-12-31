import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import type { Duration } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { cheapPicks } from "./journey.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { codeWord } from "./live-checks/turns.ts";
import { awaitGone, claudeProcesses, eachOnce, isClaudeCodeItself } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

const warmMessages = [
  `Remember the code word ${codeWord}. Reply with the single word ok.`,
  "Reply with the single word two.",
  "Reply with the single word three.",
  "What was the code word I asked you to remember? Reply with that word only.",
] as const;

/** What the journey saw of Claude Code's processes. */
export interface WarmResult {
  readonly updates: ReadonlyArray<SessionUpdate>;
  /** Claude Code itself, once each Turn had ended, by the Turn's place. */
  readonly processesAfterEachTurn: ReadonlyArray<ReadonlyArray<ProcessIdentity>>;
  /** Claude Code itself after the idle time, before the third message. */
  readonly afterTheIdleTime: ReadonlyArray<ProcessIdentity>;
  /** The process the journey ended by its id, with every process it had started. */
  readonly runningBeforeTheKill: ReadonlyArray<ProcessIdentity>;
  /** Of those, the ones that still ran a while after the end. */
  readonly leftAfterTheKill: ReadonlyArray<ProcessIdentity>;
  /** Every `claude` process and those they started, as the Host stopped. */
  readonly runningBeforeStop: ReadonlyArray<ProcessIdentity>;
  /** Of those, the ones still running after the Host stopped, and any other `claude` below it. */
  readonly leftAfterStop: ReadonlyArray<ProcessIdentity>;
}

const claudeItself = () => claudeProcesses().filter(isClaudeCodeItself);

const sendAndAwait = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  received: Queue.Queue<SessionUpdate>,
  updates: Array<SessionUpdate>,
  text: string,
) {
  const before = heldOf(updates).turns.size;
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
  const ended = () => {
    const turns = [...heldOf(updates).turns.values()];
    return turns.length > before && turns.every((turn) => turn.end !== null);
  };
  yield* Effect.gen(function* () {
    while (!ended()) {
      updates.push(yield* Queue.take(received));
    }
  }).pipe(Effect.timeout("3 minutes"));
  return claudeItself();
});

/**
 * Sends `warmMessages` in one Session on the Harness behind `sdk`, with Project Trust off: the
 * third after `idleFor` of real time, the fourth after the journey ended Claude Code's process,
 * found as a child of this process, which runs the Host, by its id. It spends the user's usage.
 */
export const liveWarmJourney = Effect.fn("liveWarmJourney")(function* (
  sdk: AgentSdk,
  idleFor: Duration.Duration,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const seen = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      yield* awaitStartUp(client, sessionId);
      yield* client.ChangeSessionSettings({ sessionId, picks: cheapPicks });
      const received = yield* Queue.unbounded<SessionUpdate>();
      yield* client.OpenSession({ sessionId }).pipe(
        Stream.runForEach((update) => Queue.offer(received, update)),
        Effect.forkScoped,
      );
      const updates: Array<SessionUpdate> = [];
      const [first, second, third, fourth] = warmMessages;
      const turn = (text: string) => sendAndAwait(client, sessionId, received, updates, text);
      const afterFirst = yield* turn(first);
      const afterSecond = yield* turn(second);
      yield* Effect.sleep(idleFor);
      const afterTheIdleTime = claudeItself();
      const afterThird = yield* turn(third);
      const [only, ...others] = afterThird;
      const pid = only === undefined || others.length > 0 ? undefined : only.pid;
      const runningBeforeTheKill = pid === undefined ? [] : claudeProcesses();
      if (pid !== undefined) {
        process.kill(pid, "SIGTERM");
      }
      const leftAfterTheKill = yield* awaitGone(runningBeforeTheKill);
      const afterFourth = yield* turn(fourth);
      return {
        updates,
        processesAfterEachTurn: [afterFirst, afterSecond, afterThird, afterFourth],
        afterTheIdleTime,
        runningBeforeTheKill,
        leftAfterTheKill,
        runningBeforeStop: claudeProcesses(),
      };
    }),
  );
  const leftAfterStop = [...(yield* awaitGone(seen.runningBeforeStop)), ...claudeProcesses()];
  return { ...seen, leftAfterStop: eachOnce(leftAfterStop) } satisfies WarmResult;
}, Effect.provide(NodeFileSystem.layer));

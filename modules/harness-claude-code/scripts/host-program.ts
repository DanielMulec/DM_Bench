import type { HostClient } from "@dm-bench/core/client";
import type { SessionId, SessionItemId, SessionUpdate } from "@dm-bench/core/shapes";
import { Data, Effect, Option, Queue, Redacted, Stream } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";

import { heldOf } from "./held.ts";

class HostProgramFailed extends Data.TaggedError("HostProgramFailed")<{
  readonly message: string;
}> {}

/** Follows the Session until what it delivered is `done`; fails after three minutes. */
export const followUntil = Effect.fnUntraced(function* (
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

/** Whether the Turn that holds the message has ended. */
export const turnEnded = (turnOf: SessionItemId) => (updates: ReadonlyArray<SessionUpdate>) => {
  const { items, turns } = heldOf(updates);
  const turnId = items.get(turnOf)?.turnId;
  return turnId !== undefined && turnId !== null && (turns.get(turnId)?.end ?? null) !== null;
};

export const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) =>
      Option.isSome(head) && head.value._tag === "WholeSession" ? head.value : undefined,
    ),
  );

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

/** The Host program in a process of its own, killed as the scope closes, by the id it had from its start. */
export const hostProgram = Effect.fnUntraced(function* (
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
  const url = yield* addressOf(child).pipe(
    Effect.timeoutOption("1 minute"),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new HostProgramFailed({ message: "The Host gave out no address in time." })),
        onSome: Effect.succeed,
      }),
    ),
  );
  return { url, pid: child.pid };
});

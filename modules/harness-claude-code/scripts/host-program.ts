import type { HostClient } from "@dm-bench/core/client";
import type { SessionId, SessionItemId, SessionUpdate, WholeSession } from "@dm-bench/core/shapes";
import { HostEndpoint } from "@dm-bench/core/test-killable-host";
import { Data, Effect, Option, Queue, Redacted, Schema, Stream } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { heldOf } from "./held.ts";
import { startedBy } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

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

/** Asks for the whole Session until it stands as `holds` says; fails after a minute. */
export const untilWhole = (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
) =>
  Effect.gen(function* () {
    for (;;) {
      const whole = yield* wholeOf(client, sessionId);
      if (whole !== undefined && holds(whole)) {
        return whole;
      }
      yield* Effect.sleep("100 millis");
    }
  }).pipe(Effect.timeout("1 minute"));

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

const decodeEndpoint = Schema.decodeUnknownEffect(HostEndpoint);

const addressOf = (child: ChildProcess, dataFolder: string) =>
  Effect.callback<string, HostProgramFailed>((resume) => {
    const readiness = `DM Bench Host on ${dataFolder}, listening on `;
    const lines = child.stdout === null ? undefined : createInterface({ input: child.stdout });
    const onLine = (line: string) => {
      if (line.startsWith(readiness)) {
        resume(
          Effect.mapError(
            decodeEndpoint(line.slice(readiness.length)),
            ({ message }) => new HostProgramFailed({ message: `${line}: ${message}` }),
          ),
        );
      }
    };
    const onEnd = (code: number | null) =>
      resume(Effect.fail(new HostProgramFailed({ message: `The Host ended with ${code}.` })));
    const onError = (error: Error) =>
      resume(Effect.fail(new HostProgramFailed({ message: error.message })));
    lines?.on("line", onLine);
    child.once("exit", onEnd);
    child.once("error", onError);
    return Effect.sync(() => {
      lines?.off("line", onLine);
      child.off("exit", onEnd);
      child.off("error", onError);
    });
  });

/**
 * The Host program in a process of its own, killed alone as the scope closes, by the id it had from its
 * start. What it had started, as `startedByIt` saw it at any call or a last look before the kill, is
 * then to end by itself; `outlivedIt` tells what did not and was killed.
 */
export const hostProgram = Effect.fnUntraced(function* (
  dataFolder: string,
  access: Redacted.Redacted<string>,
) {
  const program = join(import.meta.dirname, "../../../programs/host/src/main.ts");
  const outlived: Array<ProcessIdentity> = [];
  const { child, started } = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(
        process.execPath,
        [program, "--port", "0", "--data-folder", dataFolder, "--stop-when-input-ends"],
        {
          env: { ...process.env, DM_BENCH_HOST_ACCESS: Redacted.value(access) },
          stdio: ["pipe", "pipe", "inherit"],
        },
      );
      return { child, started: startedBy(child) };
    }),
    Effect.fnUntraced(function* ({ child, started }) {
      const lastLook = yield* Effect.exit(Effect.sync(started.look));
      yield* killed(child).pipe(
        Effect.ensuring(
          Effect.map(started.endThoseLeft(), (left) => {
            outlived.push(...left);
          }),
        ),
      );
      yield* lastLook;
    }),
  );
  const url = yield* addressOf(child, dataFolder).pipe(
    Effect.timeoutOption("1 minute"),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new HostProgramFailed({ message: "The Host gave out no address in time." })),
        onSome: Effect.succeed,
      }),
    ),
  );
  return {
    url,
    pid: child.pid,
    startedByIt: started.look,
    outlivedIt: (): ReadonlyArray<ProcessIdentity> => outlived,
  };
});

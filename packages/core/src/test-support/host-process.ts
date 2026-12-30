import { Deferred, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { connect } from "./warm-streams.ts";

const HostTold = Schema.fromJsonString(
  Schema.Union([
    Schema.TaggedStruct("Ready", {
      url: Schema.String.check(Schema.isPattern(/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\S*$/u)),
    }),
    Schema.TaggedStruct("StreamAsked", {}),
  ]),
);

/** What `killable-host.ts` prints: a line of its own on its standard output, whole or not at all. */
export const tellTheTest = Schema.encodeSync(HostTold);

const startProcess = (dataFolder: string) => {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "killable-host.ts"), dataFolder],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const ended = Deferred.makeUnsafe<NodeJS.Signals | null, Error>();
  const ready = Deferred.makeUnsafe<string>();
  const streamAsked = Deferred.makeUnsafe<void>();
  const started = { child, ended, ready, streamAsked, diagnostics: "" };
  child.on("error", (error) => Deferred.doneUnsafe(ended, Effect.fail(error)));
  child.once("close", (_code, signal) => Deferred.doneUnsafe(ended, Effect.succeed(signal)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const told = Option.getOrUndefined(Schema.decodeOption(HostTold)(line));
    if (told?._tag === "Ready") {
      Deferred.doneUnsafe(ready, Effect.succeed(told.url));
    } else if (told?._tag === "StreamAsked") {
      Deferred.doneUnsafe(streamAsked, Effect.void);
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    started.diagnostics += chunk.toString();
  });
  return started;
};

type HostProcess = ReturnType<typeof startProcess>;

const within = <A, E>(limit: `${number} seconds`, wait: Effect.Effect<A, E>) =>
  wait.pipe(Effect.timeout(limit), Effect.orDie, TestClock.withLive);

const signalOnceKilled = ({ child, ended }: HostProcess) =>
  within(
    "5 seconds",
    Effect.andThen(
      Effect.sync(() => child.kill("SIGKILL")),
      Deferred.await(ended),
    ),
  );

const untilTold = <A>(host: HostProcess, told: Deferred.Deferred<A>) => {
  const endedFirst = Effect.flatMap(Deferred.await(host.ended), () =>
    Effect.die(new Error(`The Host's process ended: ${host.diagnostics}`)),
  );
  return within("20 seconds", Effect.raceFirst(Deferred.await(told), endedFirst));
};

/**
 * A Host in a process of its own on the Data Folder, with a Client of it. `kill` ends it at once,
 * with no stop of its own, as the test's end does where it still runs.
 */
export const killableHost = Effect.fnUntraced(function* (dataFolder: string) {
  const host = yield* Effect.acquireRelease(
    Effect.sync(() => startProcess(dataFolder)),
    signalOnceKilled,
  );
  const url = yield* untilTold(host, host.ready);
  const client = yield* connect({ url, port: Number(new URL(url).port) });
  return {
    client,
    kill: signalOnceKilled(host),
    untilStreamAsked: untilTold(host, host.streamAsked),
  };
});

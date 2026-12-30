import { Deferred, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

import { connectionPath } from "../shapes.ts";
import { connect } from "./warm-streams.ts";

const loopbackEndpoint =
  /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?<port>[1-9]\d{0,4})(?<path>\/.*)$/u;

const isEndpointOfAHost = (url: string) => {
  const { path, port } = loopbackEndpoint.exec(url)?.groups ?? {};
  return Number(port) <= 65_535 && path === connectionPath;
};

/** What the Host's process tells the test, a line of JSON each. */
export const HostTold = Schema.fromJsonString(
  Schema.Union([
    Schema.TaggedStruct("Ready", {
      url: Schema.String.check(
        Schema.makeFilter(isEndpointOfAHost, { expected: "the endpoint of a Host on loopback" }),
      ),
    }),
    Schema.TaggedStruct("StreamAsked", {}),
    Schema.TaggedStruct("ReplacementWaits", {}),
  ]),
);

/** What `killable-host.ts` prints: a line of its own on its standard output, whole or not at all. */
export const tellTheTest = Schema.encodeSync(HostTold);

const isIn = (folder: string, path: string) => {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
};

const isOutsideOf = (installed: string, folder: string) => {
  try {
    return !isIn(realpathSync(installed), folder);
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
};

/**
 * The folder at the path, with its links followed, where a Host of a test may run on it: an existing
 * one under the system's folder for temporary files, and neither the Installed Copy's Data Folder,
 * also where that is a link, nor one inside it.
 */
export const throwawayFolderAt = (path: string, home = homedir()): Option.Option<string> => {
  const installed = join(home, ".dmbench");
  if (!isAbsolute(path) || isIn(installed, resolve(path))) {
    return Option.none();
  }
  const temporary = realpathSync(tmpdir());
  return Option.liftThrowable(() => realpathSync(path))().pipe(
    Option.filter((folder) => folder !== temporary && isIn(temporary, folder)),
    Option.filter((folder) => isOutsideOf(installed, folder)),
    Option.filter((folder) => statSync(folder).isDirectory()),
  );
};

/**
 * What stands still in the Host's process: a stream asked whether it takes the next message, which
 * never answers; the next message, behind a stream that does not take it and ends in an hour; or the
 * whole process, once a message was selected for a second stream, before it is handed over there.
 */
export const StandsStill = Schema.Literals([
  "theStreamAsked",
  "theNextMessage",
  "theProcessAtAReplacement",
]);
type StandsStill = typeof StandsStill.Type;

const startProcess = (dataFolder: string, standsStill: StandsStill) => {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "killable-host.ts"), dataFolder, standsStill],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const ended = Deferred.makeUnsafe<NodeJS.Signals | null, Error>();
  const ready = Deferred.makeUnsafe<string>();
  const streamAsked = Deferred.makeUnsafe<void>();
  const replacementWaits = Deferred.makeUnsafe<void>();
  const started = { child, ended, ready, streamAsked, replacementWaits, diagnostics: "" };
  child.on("error", (error) => Deferred.doneUnsafe(ended, Effect.fail(error)));
  child.once("close", (_code, signal) => Deferred.doneUnsafe(ended, Effect.succeed(signal)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const told = Option.getOrUndefined(Schema.decodeOption(HostTold)(line));
    if (told?._tag === "Ready") {
      Deferred.doneUnsafe(ready, Effect.succeed(told.url));
    } else if (told?._tag === "StreamAsked") {
      Deferred.doneUnsafe(streamAsked, Effect.void);
    } else if (told?._tag === "ReplacementWaits") {
      Deferred.doneUnsafe(replacementWaits, Effect.void);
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
export const killableHost = Effect.fnUntraced(function* (
  dataFolder: string,
  standsStill: StandsStill = "theStreamAsked",
) {
  const host = yield* Effect.acquireRelease(
    Effect.sync(() => startProcess(dataFolder, standsStill)),
    signalOnceKilled,
  );
  const url = yield* untilTold(host, host.ready);
  const client = yield* connect({ url });
  return {
    client,
    kill: signalOnceKilled(host),
    untilStreamAsked: untilTold(host, host.streamAsked),
    untilReplacementWaits: untilTold(host, host.replacementWaits),
  };
});

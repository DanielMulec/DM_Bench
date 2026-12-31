import { Deferred, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

import { owedPieces } from "../owed-work.ts";
import { connectionPath } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { inDatabase } from "./client-requests.ts";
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
    Schema.TaggedStruct("OwedWorkWaits", {}),
    Schema.TaggedStruct("TitleAsked", {}),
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
 * What stands still in the Host's process: a stream asked for the next message; that message, behind
 * a stream that takes none and ends in an hour; the whole process, before it hands a message to a
 * second stream; or each title call and each name handed to a stream, which get no answer.
 */
export const StandsStill = Schema.Literals([
  "theStreamAsked",
  "theNextMessage",
  "theProcessAtAReplacement",
  "theTitles",
]);

/**
 * The kind of owed work at which a killable Host's list stands still, once a test put a piece of it on
 * a Session's list: what the Session owes behind it is saved and never carried out.
 */
export const listStandsStill = owedPieces("standsStill", Schema.Struct({}));
type StandsStill = typeof StandsStill.Type;

const startProcess = (dataFolder: string, standsStill: StandsStill, searchPath?: string) => {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "killable-host.ts"), dataFolder, standsStill],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...(searchPath === undefined ? null : { PATH: searchPath }) },
    },
  );
  const ended = Deferred.makeUnsafe<NodeJS.Signals | null, Error>();
  const ready = Deferred.makeUnsafe<string>();
  const streamAsked = Deferred.makeUnsafe<void>();
  const replacementWaits = Deferred.makeUnsafe<void>();
  const owedWorkWaits = Deferred.makeUnsafe<void>();
  const titleAsked = Deferred.makeUnsafe<void>();
  const waits = { streamAsked, replacementWaits, owedWorkWaits, titleAsked };
  const started = { child, ended, ready, ...waits, diagnostics: "" };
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
    } else if (told?._tag === "OwedWorkWaits") {
      Deferred.doneUnsafe(owedWorkWaits, Effect.void);
    } else if (told?._tag === "TitleAsked") {
      Deferred.doneUnsafe(titleAsked, Effect.void);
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
 * with no stop of its own, as the test's end does where it still runs. `searchPath` is its `PATH`.
 */
export const killableHost = Effect.fnUntraced(function* (
  dataFolder: string,
  standsStill: StandsStill = "theStreamAsked",
  searchPath?: string,
) {
  const host = yield* Effect.acquireRelease(
    Effect.sync(() => startProcess(dataFolder, standsStill, searchPath)),
    signalOnceKilled,
  );
  const url = yield* untilTold(host, host.ready);
  const client = yield* connect({ url });
  return {
    client,
    url,
    kill: signalOnceKilled(host),
    holdTheListOf: (sessionId: SessionId) =>
      Effect.sync(() => {
        const { kind, saved } = listStandsStill.owes({});
        inDatabase(dataFolder, (db) =>
          db
            .prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)")
            .run(sessionId, kind, saved),
        );
      }),
    untilTheListStandsStill: untilTold(host, host.owedWorkWaits),
    untilTitleAsked: untilTold(host, host.titleAsked),
    untilStreamAsked: untilTold(host, host.streamAsked),
    untilReplacementWaits: untilTold(host, host.replacementWaits),
  };
});

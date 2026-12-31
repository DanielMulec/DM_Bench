import { Clock, Console, Deferred, Effect, Logger, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

import { startHost } from "../host.ts";
import type { HostModule } from "../host.ts";
import { owedPieces } from "../owed-work/kinds.ts";
import { connectionPath } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { inDatabase } from "./client-requests.ts";
import { access, connect } from "./warm-streams.ts";

const loopbackEndpoint =
  /^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?<port>[1-9]\d{0,4})(?<path>\/.*)$/u;

const isEndpointOfAHost = (url: string) => {
  const { path, port } = loopbackEndpoint.exec(url)?.groups ?? {};
  return Number(port) <= 65_535 && path === connectionPath;
};

/** The address of a Host on the loopback address, with a port that can be and the path of its connection. */
export const HostEndpoint = Schema.String.check(
  Schema.makeFilter(isEndpointOfAHost, { expected: "the endpoint of a Host on loopback" }),
);

/** What the Host's process tells the test, a line of JSON each. */
export const HostTold = Schema.fromJsonString(
  Schema.Union([
    Schema.TaggedStruct("Ready", { url: HostEndpoint }),
    Schema.TaggedStruct("StreamAsked", {}),
    Schema.TaggedStruct("TrustAsked", {}),
    Schema.TaggedStruct("ContinuationHanded", {}),
    Schema.TaggedStruct("ReplacementWaits", {}),
    Schema.TaggedStruct("OwedWorkWaits", {}),
    Schema.TaggedStruct("TitleAsked", {}),
    Schema.TaggedStruct("OwedWorkGivenUp", {}),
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
 * What stands still in the Host's process, such as `theNextMessage` behind a stream that takes none, or
 * the process itself before it hands a message to a second stream. `theTitles`, calls and names handed to
 * a stream, get no answer, no wait on `theClock` is ever over, and `theContinuation` works on.
 */
export const StandsStill = Schema.Literals([
  "theStreamAsked",
  "theNextMessage",
  "theProcessAtAReplacement",
  "theTitles",
  "theStreamAsItEnds",
  "theClock",
  "nothingAndNamesAreRefused",
  "theContinuation",
  "whatComesBeforeAStream",
  "theContinuationTakenInSilence",
  "theContinuationNeverRead",
]);
export type StandsStill = typeof StandsStill.Type;

const listStandsStill = owedPieces("standsStill", Schema.Struct({}));

/**
 * The kind of owed work of which a killable Host fails each try; once it gave a piece up, it tells the
 * test, and the piece stays on the list.
 */
export const alwaysFails = owedPieces("alwaysFails", Schema.Struct({}));

interface HostProgram {
  /** The file that calls `runKillableHost`: the Core's own, on a stand-in for a Harness, unless named. */
  readonly program?: string;
  /** Its `PATH`, that of the test unless named. */
  readonly searchPath?: string;
}

const startProcess = (
  dataFolder: string,
  standsStill: StandsStill,
  { program = join(import.meta.dirname, "killable-host.ts"), searchPath }: HostProgram,
) => {
  const child = spawn(process.execPath, [program, dataFolder, standsStill], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...(searchPath === undefined ? null : { PATH: searchPath }) },
  });
  const ended = Deferred.makeUnsafe<NodeJS.Signals | null, Error>();
  const ready = Deferred.makeUnsafe<string>();
  const waits = {
    StreamAsked: Deferred.makeUnsafe<void>(),
    TrustAsked: Deferred.makeUnsafe<void>(),
    ContinuationHanded: Deferred.makeUnsafe<void>(),
    ReplacementWaits: Deferred.makeUnsafe<void>(),
    OwedWorkWaits: Deferred.makeUnsafe<void>(),
    TitleAsked: Deferred.makeUnsafe<void>(),
    OwedWorkGivenUp: Deferred.makeUnsafe<void>(),
  };
  const started = { child, ended, ready, waits, diagnostics: "" };
  child.on("error", (error) => Deferred.doneUnsafe(ended, Effect.fail(error)));
  child.once("close", (_code, signal) => Deferred.doneUnsafe(ended, Effect.succeed(signal)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const told = Option.getOrUndefined(Schema.decodeOption(HostTold)(line));
    if (told?._tag === "Ready") {
      Deferred.doneUnsafe(ready, Effect.succeed(told.url));
    } else if (told !== undefined) {
      Deferred.doneUnsafe(waits[told._tag], Effect.void);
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
 * with no stop of its own, as the test's end does where it still runs. `holdTheListOf` has a Session's
 * list stand still from the next work on, which is saved and never carried out.
 */
export const killableHost = Effect.fnUntraced(function* (
  dataFolder: string,
  standsStill: StandsStill = "theStreamAsked",
  program: HostProgram = {},
) {
  const host = yield* Effect.acquireRelease(
    Effect.sync(() => startProcess(dataFolder, standsStill, program)),
    signalOnceKilled,
  );
  const url = yield* untilTold(host, host.ready);
  const client = yield* connect({ url });
  const { pid } = host.child;
  if (pid === undefined) {
    return yield* Effect.die(new Error("The Host's process has no id."));
  }
  return {
    client,
    url,
    processId: pid,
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
    untilTheListStandsStill: untilTold(host, host.waits.OwedWorkWaits),
    untilTitleAsked: untilTold(host, host.waits.TitleAsked),
    untilOwedWorkGivenUp: untilTold(host, host.waits.OwedWorkGivenUp),
    untilStreamAsked: untilTold(host, host.waits.StreamAsked),
    untilTrustAsked: untilTold(host, host.waits.TrustAsked),
    untilContinuationHanded: untilTold(host, host.waits.ContinuationHanded),
    untilReplacementWaits: untilTold(host, host.waits.ReplacementWaits),
  };
});

const standingStill = listStandsStill.kind({
  atHostStart: "cancelled",
  carryOut: () => Effect.andThen(Console.log(tellTheTest({ _tag: "OwedWorkWaits" })), Effect.never),
});

const failing = alwaysFails.kind({
  atHostStart: "takenUpAgain",
  carryOut: () => Effect.fail({ message: "Each try fails." }),
  onGivenUp: () =>
    Effect.andThen(Console.log(tellTheTest({ _tag: "OwedWorkGivenUp" })), Effect.never),
});

const onAClockThatStands = <A, E>(host: Effect.Effect<A, E>) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.provide(Effect.andThen(TestClock.setTime(now), host), TestClock.layer()),
  );

const runHostOn = (folder: string, module: HostModule) =>
  Effect.scoped(
    startHost({
      dataFolder: folder,
      port: 0,
      access,
      modules: [{ ...module, owedWork: [standingStill, failing] }],
    }).pipe(
      Effect.tap(({ url }) => Console.log(tellTheTest({ _tag: "Ready", url }))),
      Effect.andThen(Effect.never),
    ),
  );

const whereTheClockStands: ReadonlySet<StandsStill> = new Set([
  "theClock",
  "whatComesBeforeAStream",
  "theContinuationTakenInSilence",
  "theContinuationNeverRead",
]);

const refuseToStart = Effect.andThen(
  Console.error(
    "The Host of a test runs only on an existing throwaway folder, named by its absolute path, and told what stands still in it.",
  ),
  Effect.sync(() => {
    process.exitCode = 2;
  }),
);

/**
 * Runs the Host that `killableHost` starts, as the program of its process: on the Data Folder the
 * process was given, its Slot filled as `moduleWhere` says.
 */
export const runKillableHost = (
  moduleWhere: (standsStill: StandsStill, dataFolder: string) => HostModule,
): void => {
  const [, , dataFolder = "", standsStill] = process.argv;
  Effect.runFork(
    Option.match(
      Option.all({
        folder: throwawayFolderAt(dataFolder),
        still: Schema.decodeUnknownOption(StandsStill)(standsStill),
      }),
      {
        onNone: () => refuseToStart,
        onSome: ({ folder, still }) => {
          const host = runHostOn(folder, moduleWhere(still, folder));
          return whereTheClockStands.has(still) ? onAClockThatStands(host) : host;
        },
      },
    ).pipe(Effect.provideService(Logger.LogToStderr, true)),
  );
};

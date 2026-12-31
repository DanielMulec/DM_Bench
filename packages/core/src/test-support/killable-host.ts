import { Console, Duration, Effect, Logger, Option, Schema } from "effect";
import { writeSync } from "node:fs";

import { startHost } from "../host.ts";
import type { HostModule } from "../host.ts";
import { listStandsStill, StandsStill, tellTheTest, throwawayFolderAt } from "./host-process.ts";
import { access, warmAdapterFixture } from "./warm-streams.ts";

const [, , dataFolder = "", standsStill] = process.argv;

const stopTheProcessWhereItIs = Effect.sync(() => {
  writeSync(process.stdout.fd, `${tellTheTest({ _tag: "ReplacementWaits" })}\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});

const stoppingAtTheSecondStream = (): HostModule => {
  const { id, harnessAdapter } = warmAdapterFixture().module;
  let streams = 0;
  const recordTrustBeforeEachStreamStarts = () =>
    Effect.suspend(() => {
      streams += 1;
      return streams === 1 ? Effect.void : stopTheProcessWhereItIs;
    });
  return {
    id,
    harnessAdapter: () => ({ ...harnessAdapter(), recordTrust: recordTrustBeforeEachStreamStarts }),
  };
};

const moduleWhere = (still: typeof StandsStill.Type): HostModule => {
  switch (still) {
    case "theProcessAtAReplacement":
      return stoppingAtTheSecondStream();
    case "theNextMessage":
      return warmAdapterFixture("1 hour", () => Effect.succeed(false)).module;
    case "theStreamAsked":
      return warmAdapterFixture(Duration.zero, () =>
        Effect.andThen(Console.log(tellTheTest({ _tag: "StreamAsked" })), Effect.never),
      ).module;
    case "theTitles":
      return warmAdapterFixture(undefined, undefined, {
        makeTitle: () =>
          Effect.andThen(Console.log(tellTheTest({ _tag: "TitleAsked" })), Effect.never),
        nameConversation: () => Effect.never,
        namesOnStream: true,
      }).module;
  }
};

const standingStill = listStandsStill.kind({
  atHostStart: "cancelled",
  carryOut: () => Effect.andThen(Console.log(tellTheTest({ _tag: "OwedWorkWaits" })), Effect.never),
});

const runHostOn = (folder: string, still: typeof StandsStill.Type) =>
  Effect.scoped(
    startHost({
      dataFolder: folder,
      port: 0,
      access,
      modules: [{ ...moduleWhere(still), owedWork: [standingStill] }],
    }).pipe(
      Effect.tap(({ url }) => Console.log(tellTheTest({ _tag: "Ready", url }))),
      Effect.andThen(Effect.never),
    ),
  );

const refuseToStart = Effect.andThen(
  Console.error(
    "The Host of a test runs only on an existing throwaway folder, named by its absolute path, and told what stands still in it.",
  ),
  Effect.sync(() => {
    process.exitCode = 2;
  }),
);

Effect.runFork(
  Option.match(
    Option.all({
      folder: throwawayFolderAt(dataFolder),
      still: Schema.decodeUnknownOption(StandsStill)(standsStill),
    }),
    {
      onNone: () => refuseToStart,
      onSome: ({ folder, still }) => runHostOn(folder, still),
    },
  ).pipe(Effect.provideService(Logger.LogToStderr, true)),
);

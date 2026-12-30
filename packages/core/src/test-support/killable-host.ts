import { Console, Duration, Effect, Logger, Option } from "effect";

import { startHost } from "../host.ts";
import { tellTheTest, throwawayFolderAt } from "./host-process.ts";
import { access, warmAdapterFixture } from "./warm-streams.ts";

const [, , dataFolder = "", nextMessage] = process.argv;
const fixture =
  nextMessage === "waitsForTheStreamsEnd"
    ? warmAdapterFixture("1 hour", () => Effect.succeed(false))
    : warmAdapterFixture(Duration.zero, () =>
        Effect.andThen(Console.log(tellTheTest({ _tag: "StreamAsked" })), Effect.never),
      );

const runHostOn = (folder: string) =>
  Effect.scoped(
    startHost({ dataFolder: folder, port: 0, access, modules: [fixture.module] }).pipe(
      Effect.tap(({ url }) => Console.log(tellTheTest({ _tag: "Ready", url }))),
      Effect.andThen(Effect.never),
    ),
  );

const refuseToStart = Effect.andThen(
  Console.error(
    "The Host of a test runs only on an existing throwaway folder, named by its absolute path.",
  ),
  Effect.sync(() => {
    process.exitCode = 2;
  }),
);

Effect.runFork(
  Option.match(throwawayFolderAt(dataFolder), {
    onNone: () => refuseToStart,
    onSome: runHostOn,
  }).pipe(Effect.provideService(Logger.LogToStderr, true)),
);

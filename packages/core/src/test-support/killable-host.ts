import { Console, Duration, Effect, Logger } from "effect";
import { isAbsolute } from "node:path";

import { startHost } from "../host.ts";
import { tellTheTest } from "./host-process.ts";
import { access, warmAdapterFixture } from "./warm-streams.ts";

const [, , dataFolder] = process.argv;
const fixture = warmAdapterFixture(Duration.zero, () =>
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
  Console.error("The Host of a test is started with the absolute path of a Data Folder."),
  Effect.sync(() => {
    process.exitCode = 2;
  }),
);

Effect.runFork(
  (dataFolder !== undefined && isAbsolute(dataFolder) ? runHostOn(dataFolder) : refuseToStart).pipe(
    Effect.provideService(Logger.LogToStderr, true),
  ),
);

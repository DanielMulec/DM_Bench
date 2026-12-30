import { Console, Duration, Effect } from "effect";

import { startHost } from "../host.ts";
import { access, streamAsked, warmAdapterFixture } from "./warm-streams.ts";

const [, , dataFolder = ""] = process.argv;
const fixture = warmAdapterFixture(Duration.zero, () =>
  Effect.andThen(Console.log(streamAsked), Effect.never),
);

Effect.runFork(
  Effect.scoped(
    startHost({
      dataFolder,
      port: 0,
      access,
      modules: [fixture.module],
    }).pipe(
      Effect.tap(({ url }) => Console.log(url)),
      Effect.andThen(Effect.never),
    ),
  ),
);

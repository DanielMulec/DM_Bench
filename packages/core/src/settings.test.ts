import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Scheduler } from "effect";

import type { HarnessAdapter, HarnessAnswer } from "./harness-contract.ts";
import { Settings } from "./settings.ts";
import { servicesOn } from "./test-support/host-services.ts";
import { throwawayDataFolder, warmAdapterFixture } from "./test-support/warm-streams.ts";

const declaresNothing: HarnessAnswer = {
  slashCommands: [],
  declare: () => ({ options: [], unsupportedModes: [] }),
};

describe("the wait for what the Harness declares in a Working Folder", () => {
  it.effect("ends with a Turn's answer, however far the wait has begun as that is kept", () =>
    Effect.gen(function* () {
      const askedIn = new Set<string>();
      const adapter: HarnessAdapter = {
        ...warmAdapterFixture().module.harnessAdapter(),
        askDeclarations: (folder) =>
          Effect.andThen(
            Effect.sync(() => askedIn.add(folder)),
            Effect.never,
          ),
      };
      const services = yield* Layer.build(servicesOn(adapter, yield* throwawayDataFolder));
      const settings = yield* Effect.provideContext(Settings, services);
      const stillWaiting = new Array<number>();
      const askedAtStep = new Array<boolean>();

      for (let step = 0; step < 100; step += 1) {
        const folder = `/Users/someone/code/${step}`;
        const waiting = yield* settings
          .ensureDeclarations(folder)
          .pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 1), Effect.forkChild);
        yield* Effect.forEach(Array.from({ length: step }), () => Effect.yieldNow);
        askedAtStep.push(askedIn.has(folder));
        yield* settings.answered(folder, declaresNothing);
        for (let asked = 0; asked < 200 && waiting.pollUnsafe() === undefined; asked += 1) {
          yield* Effect.yieldNow;
        }
        if (waiting.pollUnsafe() === undefined) {
          stillWaiting.push(step);
        }
      }

      assert.deepStrictEqual(stillWaiting, []);
      // From before the wait's first step to where the Harness was asked already.
      assert.deepStrictEqual([askedAtStep.at(0), askedAtStep.at(-1)], [false, true]);
    }),
  );
});

import { Effect } from "effect";
import { TestClock } from "effect/testing";

export const sleepDueIn = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at === timestamp + millis);
    }),
  );

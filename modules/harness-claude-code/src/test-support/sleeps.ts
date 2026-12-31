import { Effect } from "effect";
import { TestClock } from "effect/testing";

/** Whether a sleep on the test clock falls due in `millis`. */
export const sleepDueIn = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at === timestamp + millis);
    }),
  );

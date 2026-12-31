import { Effect, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";

import { shell } from "./shell-state.ts";

const pageClock = ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" }));

export const stopLongTimers = () => {
  for (const timer of shell.longTimers.values()) {
    timer.interruptUnsafe();
  }
  shell.longTimers.clear();
};

/** Has the page's waits of 30 s or more run on Effect's test clock, and the shorter ones as ever. */
export const putLongTimersOnTheTestClock = (page: Window & typeof globalThis) => {
  const clearNative = page.clearTimeout.bind(page);
  const setNative = page.setTimeout.bind(page);
  stopLongTimers();
  let last = 0;
  Reflect.set(page, "setTimeout", (run: () => void, millis = 0) => {
    if (millis < 30_000) {
      return setNative(run, millis);
    }
    last -= 1;
    const id = last;
    const ran = Effect.sync(() => {
      shell.longTimers.delete(id);
      run();
    });
    shell.longTimers.set(id, pageClock.runFork(Effect.andThen(Effect.sleep(millis), ran)));
    return id;
  });
  Reflect.set(page, "clearTimeout", (id: number | undefined) => {
    const timer = id === undefined ? undefined : shell.longTimers.get(id);
    if (id === undefined || timer === undefined) {
      clearNative(id);
      return;
    }
    shell.longTimers.delete(id);
    timer.interruptUnsafe();
  });
};

export const passTime = (millis: number) => pageClock.runPromise(TestClock.adjust(millis));

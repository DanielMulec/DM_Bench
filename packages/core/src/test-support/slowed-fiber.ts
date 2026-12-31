import { assert } from "@effect/vitest";
import { Effect, Fiber, Scheduler } from "effect";
import { StatementSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

type AnyFiber = Fiber.Fiber<unknown, unknown>;

class SlowingScheduler extends Scheduler.MixedScheduler {
  #slowed: AnyFiber | undefined;
  #slowedYields = false;
  #next: (() => void) | undefined;

  slowDown(fiber: AnyFiber): void {
    this.#slowed = fiber;
    const dispatcher = fiber.currentDispatcher;
    const schedule = dispatcher.scheduleTask.bind(dispatcher);
    dispatcher.scheduleTask = (task, priority) => {
      if (this.#slowedYields) {
        this.#slowedYields = false;
        this.#next = () => schedule(task, priority);
      } else {
        schedule(task, priority);
      }
    };
  }

  #step(): void {
    const next = this.#next;
    this.#next = undefined;
    next?.();
  }

  readonly stepUntil = Effect.fnUntraced(function* (this: SlowingScheduler, done: () => boolean) {
    for (let step = 0; !done(); step += 1) {
      if (step === 1000) {
        return assert.fail("What was waited for did not happen.");
      }
      this.#step();
      yield* Effect.yieldNow;
    }
  });

  atFullSpeed(): void {
    this.#slowed = undefined;
    this.#step();
  }

  override shouldYield(fiber: AnyFiber): boolean {
    this.#slowedYields = fiber === this.#slowed;
    return this.#slowedYields || super.shouldYield(fiber);
  }
}

/**
 * Lets a test slow a fiber of a Host that runs with the `scheduler` down at a statement of its, so
 * that another overtakes it before its next; `stepUntil` has it go on a step at a time. `onStatement`
 * is told each statement that can answer with rows, how many those are, and the fiber that ran it.
 */
export const slowingAFiber = (onStatement: (sql: string, rows: number, fiber: AnyFiber) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      // oxlint-disable-next-line typescript/unbound-method -- called on its statement, and put back as it was
      const { all } = StatementSync.prototype;
      const told = function (this: StatementSync, ...params: Array<SQLInputValue>) {
        const rows = all.bind(this)(...params);
        const fiber = Fiber.getCurrent();
        if (fiber !== undefined) {
          onStatement(this.sourceSQL, rows.length, fiber);
        }
        return rows;
      };
      Object.defineProperty(StatementSync.prototype, "all", { value: told, configurable: true });
      return { all, scheduler: new SlowingScheduler() };
    }),
    ({ all, scheduler }) =>
      Effect.sync(() => {
        Object.defineProperty(StatementSync.prototype, "all", { value: all, configurable: true });
        scheduler.atFullSpeed();
      }),
  );

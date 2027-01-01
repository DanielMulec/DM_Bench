import { Effect, Fiber, Scheduler } from "effect";
import { StatementSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

import { until } from "./waits.ts";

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

  readonly stepUntil = (done: () => boolean) =>
    until(
      done,
      String(done),
      Effect.andThen(
        Effect.sync(() => this.#step()),
        Effect.yieldNow,
      ),
      1000,
    );

  atFullSpeed(): void {
    this.#slowed = undefined;
    this.#step();
  }

  override shouldYield(fiber: AnyFiber): boolean {
    this.#slowedYields = fiber === this.#slowed;
    return this.#slowedYields || super.shouldYield(fiber);
  }
}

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

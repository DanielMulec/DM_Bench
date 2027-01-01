import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Queue, Stream } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import { HarnessRequest, Permission, SessionItemId } from "../shapes.ts";
import { untilHolds } from "../test-support/waits.ts";
import { ended } from "../test-support/warm-streams.ts";
import { readingReports } from "./reading-reports.ts";

const startedByItself = (turn: string): HarnessReport => ({
  _tag: "TurnStarted",
  turn,
  task: null,
});

const request: HarnessReport = {
  _tag: "ItemReported",
  id: SessionItemId.make("the-request"),
  rawId: null,
  subagent: null,
  closing: null,
  content: new HarnessRequest({
    request: new Permission({
      tool: "Write",
      asked: "a.txt",
      toolCall: SessionItemId.make("the-call"),
      sentence: null,
      reason: null,
      blockedPath: null,
      offersAllowForSession: true,
      answer: null,
    }),
  }),
};

const everyFiberRan = Effect.repeat(Effect.yieldNow, { times: 50 });

describe("the reports read on while a Turn waits", () => {
  it.effect(
    "a request that comes after two waits on one stream are over is taken, before the Harness tells anything more, and nothing is read on behind it",
    () =>
      Effect.gen(function* () {
        const told = yield* Queue.unbounded<ReadonlyArray<HarnessReport>>();
        const firstWait = yield* Deferred.make<void>();
        const secondWait = yield* Deferred.make<void>();
        const waits = [firstWait, secondWait];
        const taken: Array<HarnessReport> = [];
        let asked = 0;
        const { over, reading } = readingReports();
        const reports = Stream.fromIterableEffectRepeat(
          Effect.suspend(() => {
            asked += 1;
            return Queue.take(told);
          }),
        );
        const untilTakenAndAsked = (reportsTaken: number, timesAsked: number) =>
          untilHolds({
            awaited: `${reportsTaken} reports taken, the Harness asked ${timesAsked} times`,
            look: Effect.sync(() => [taken.length, asked]),
            holds: ([now, times]) => now === reportsTaken && times === timesAsked,
            between: Effect.yieldNow,
            told: String,
          });
        yield* Effect.forkChild(
          Stream.runForEach(reading(reports), (report) =>
            Effect.suspend(() => {
              taken.push(report);
              if (report === request) {
                return Effect.never;
              }
              const wait = report._tag === "TurnStarted" ? waits.shift() : undefined;
              return wait === undefined
                ? Effect.void
                : Effect.raceFirst(Deferred.await(wait), over);
            }),
          ),
        );

        yield* Queue.offer(told, [startedByItself("first")]);
        yield* untilTakenAndAsked(1, 2);
        yield* Queue.offer(told, [ended("completed"), startedByItself("second")]);
        yield* untilTakenAndAsked(1, 3);
        yield* Deferred.succeed(firstWait, undefined);
        yield* untilTakenAndAsked(3, 3);
        yield* everyFiberRan;
        yield* Deferred.succeed(secondWait, undefined);
        yield* everyFiberRan;
        yield* Queue.offer(told, [request]);
        yield* everyFiberRan;

        assert.deepStrictEqual(
          taken.map(({ _tag }) => _tag),
          ["TurnStarted", "TurnEnded", "TurnStarted", "ItemReported"],
        );
        assert.strictEqual(asked, 3);
      }),
  );
});

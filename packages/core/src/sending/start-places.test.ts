import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { randomUUID } from "node:crypto";

import { SessionId } from "../shapes.ts";
import { makeStartPlaces } from "./start-places.ts";
import type { CutSession } from "./start-places.ts";

const cutOneAfterAnother = (count: number): ReadonlyArray<CutSession> =>
  Array.from({ length: count }, (_, cutAt) => ({
    sessionId: SessionId.make(randomUUID()),
    cutAt,
  }));

/** Places with a start that comes for one and holds it until it is told to end. */
const startsOn = (places: number) => {
  const startPlaces = makeStartPlaces(places);
  const started = new Array<number>();
  const comes = Effect.fnUntraced(function* (cut: CutSession) {
    const ends = Deferred.makeUnsafe<void>();
    const running = yield* Effect.forkChild(
      startPlaces.within(
        cut,
        Effect.andThen(
          Effect.sync(() => started.push(cut.cutAt)),
          Deferred.await(ends),
        ),
      ),
      { startImmediately: true },
    );
    return {
      gone: Fiber.interrupt(running),
      ends: Effect.andThen(Deferred.succeed(ends, undefined), Fiber.join(running)),
    };
  });
  return { comes, started, startPlaces };
};

describe("the places for continuations that start at once", () => {
  it.effect("go to none before the one cut first has come, and then to each in the order cut", () =>
    Effect.gen(function* () {
      const cuts = cutOneAfterAnother(4);
      const { comes, started, startPlaces } = startsOn(1);
      startPlaces.expect(cuts.toReversed());
      const [first = assert.fail("None was cut."), ...later] = cuts;
      const waiting = yield* Effect.forEach(later.toReversed(), comes);
      yield* Effect.yieldNow;
      const beforeTheFirstCame = [...started];
      const inTheirOrder = [yield* comes(first), ...waiting.toReversed()];
      const eachTime = yield* Effect.forEach(inTheirOrder, ({ ends }) =>
        Effect.andThen(
          Effect.yieldNow,
          Effect.suspend(() => Effect.as(ends, [...started])),
        ),
      );

      assert.deepStrictEqual(beforeTheFirstCame, []);
      assert.deepStrictEqual(eachTime, [[0], [0, 1], [0, 1, 2], [0, 1, 2, 3]]);
    }),
  );

  it.effect("go to as many at once as there are", () =>
    Effect.gen(function* () {
      const cuts = cutOneAfterAnother(4);
      const { comes, started, startPlaces } = startsOn(3);
      startPlaces.expect(cuts);
      yield* Effect.forEach(cuts, comes);
      yield* Effect.yieldNow;

      assert.sameMembers(started, [0, 1, 2]);
    }),
  );

  it.effect("go on past one that is expected no more, and past one that left the line", () =>
    Effect.gen(function* () {
      const [first, second, third] = cutOneAfterAnother(3);
      if (first === undefined || second === undefined || third === undefined) {
        return assert.fail("Three were cut.");
      }
      const { comes, started, startPlaces } = startsOn(1);
      startPlaces.expect([first, second, third]);
      const waiting = yield* comes(second);
      yield* comes(third);
      yield* waiting.gone;
      const whileTheFirstIsExpected = [...started];
      yield* startPlaces.expectNoMore(first.sessionId);
      yield* Effect.yieldNow;

      assert.deepStrictEqual(whileTheFirstIsExpected, []);
      assert.deepStrictEqual(started, [2]);
    }),
  );

  it.effect("are free once at most for each start, by `free` before its end or at its end", () =>
    Effect.gen(function* () {
      const [first, second, third] = cutOneAfterAnother(3);
      if (first === undefined || second === undefined || third === undefined) {
        return assert.fail("Three were cut.");
      }
      const { comes, started, startPlaces } = startsOn(1);
      const silent = yield* comes(first);
      yield* comes(second);
      yield* comes(third);
      yield* startPlaces.free(first.sessionId);
      yield* Effect.yieldNow;
      const onceFreed = [...started];
      yield* silent.ends;
      yield* Effect.yieldNow;

      assert.deepStrictEqual(onceFreed, [0, 1]);
      assert.deepStrictEqual(started, [0, 1]);
    }),
  );
});

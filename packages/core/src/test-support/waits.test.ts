import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { hostWithItsDatabase } from "./held-database.ts";
import { hostOfItsOwn, newSession, send, warmAdapterFixture, worksOn } from "./warm-streams.ts";
import {
  until,
  untilDoneOnTheClock,
  untilEnded,
  untilHolds,
  untilSeen,
  untilTurns,
  untilWhole,
} from "./waits.ts";

const sessionAtWork = Effect.gen(function* () {
  const { client } = yield* hostOfItsOwn(warmAdapterFixture());
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  yield* send(client, sessionId, worksOn);
  yield* untilTurns(client, sessionId, 2);
  return { client, sessionId };
});

const failureOf = <A, E, R>(wait: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(wait), (exit) => (Exit.isFailure(exit) ? String(exit.cause) : "It held."));

const countedWait = (holdsAt: number, limits: { looks: number; steps?: number }) =>
  Effect.gen(function* () {
    let looked = 0;
    const met = yield* Effect.exit(
      untilHolds({
        awaited: `look ${holdsAt}`,
        look: Effect.sync(() => (looked += 1)),
        holds: (look) => look === holdsAt,
        between: TestClock.adjust("10 millis"),
        ...limits,
      }),
    );
    return { met: Exit.isSuccess(met), looked, millis: yield* Clock.currentTimeMillis };
  });

describe("a wait that is not met", () => {
  it.effect("names what it awaited, and how the Session last stood", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* sessionAtWork;

      const named = yield* failureOf(untilEnded(client, sessionId, 2));
      const written = yield* failureOf(
        untilWhole(client, sessionId, ({ turns }) => turns.length > 7),
      );

      for (const failure of [named, written]) {
        assert.include(failure, "Turn 1: ended completed\nTurn 2: runs\n");
        assert.include(failure, "Queued Messages: 0");
      }
      assert.include(named, "This did not come: 2 ended Turns in the Session");
      assert.include(written, "turns.length > 7");
    }),
  );

  it.effect("names every Session of the Host where it awaits something else of the test's", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* sessionAtWork;

      const failure = yield* failureOf(untilSeen(client, () => false, "what never comes"));

      assert.include(failure, "This did not come: what never comes");
      assert.include(
        failure,
        `The Host, asked after the wait:\nSession ${sessionId}\nTurn 1: ended completed\nTurn 2: runs\n`,
      );
      assert.notInclude(failure, "Last seen");
    }),
  );

  it.effect("names what it awaited also where the Host no longer answers", () =>
    Effect.gen(function* () {
      const { client, database } = yield* hostWithItsDatabase(warmAdapterFixture());
      const holding = yield* database.hold;
      const told: Array<string> = [];
      const waiting = yield* Effect.forkChild(
        untilHolds({
          awaited: "what never comes",
          look: Effect.succeed(false),
          holds: (seen) => seen,
          between: Effect.never,
          askedAfterwards: client,
          tell: (words) => told.push(words),
        }),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(waiting);
      yield* holding.letGo;

      assert.deepStrictEqual(told, [
        "This did not come: what never comes\nThe Host, asked after the wait:\nIt did not answer.",
      ]);
    }),
  );

  it.effect("names what it awaited also where the Host has stopped", () =>
    Effect.gen(function* () {
      const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture());
      yield* stopHost;

      const failure = yield* failureOf(untilSeen(client, () => false, "what never comes", 0));

      assert.include(failure, "This did not come: what never comes");
      assert.include(failure, "It did not answer.");
    }),
  );

  it.effect("names what it awaited where no Host is asked", () =>
    Effect.gen(function* () {
      const never = false;

      assert.include(yield* failureOf(until(() => never)), "() => never");
    }),
  );

  it.effect("tells the same where the test's time runs out before its last look", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const waiting = yield* Effect.forkChild(
        untilHolds({
          awaited: "an answer",
          look: Effect.succeed(3),
          holds: () => false,
          between: Effect.never,
          told: (last) => `${last} looks`,
          tell: (words) => told.push(words),
        }),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(waiting);

      assert.deepStrictEqual(told, ["This did not come: an answer\nLast seen:\n3 looks"]);
    }),
  );
});

describe("how long a wait goes on", () => {
  it.effect("is met by the last look it may take", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* countedWait(3, { looks: 3 }), {
        met: true,
        looked: 3,
        millis: 20,
      });
    }),
  );

  it.effect("goes on after its last look as after each before it, where only looks are named", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* countedWait(4, { looks: 3 }), {
        met: false,
        looked: 3,
        millis: 30,
      });
    }),
  );

  it.effect("ends on a look, where it takes one step fewer", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* countedWait(4, { looks: 3, steps: 2 }), {
        met: false,
        looked: 3,
        millis: 20,
      });
    }),
  );

  for (const [name, holdsAt, met] of [
    ["is met by the look after its last step", 1001, true],
    ["is not met by a look past that", 1002, false],
  ] as const) {
    it.effect(`on the clock ${name}`, () =>
      Effect.gen(function* () {
        const { client } = yield* hostOfItsOwn(warmAdapterFixture());
        const startedAt = yield* Clock.currentTimeMillis;
        let looked = 0;
        const done = () => (looked += 1) === holdsAt;

        const waited = yield* Effect.exit(untilDoneOnTheClock(client, done, "1 millis"));

        assert.strictEqual(Exit.isSuccess(waited), met);
        assert.strictEqual(looked, 1001);
        assert.strictEqual((yield* Clock.currentTimeMillis) - startedAt, 1000);
      }),
    );
  }

  it.effect("letting the other fibers run is met by the look after its last step", () =>
    Effect.gen(function* () {
      let looked = 0;
      yield* until(() => (looked += 1) === 4, "the fourth look", Effect.yieldNow, 3);

      assert.strictEqual(looked, 4);
    }),
  );
});

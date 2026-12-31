import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber } from "effect";

import { hostOfItsOwn, newSession, send, warmAdapterFixture, worksOn } from "./warm-streams.ts";
import { until, untilEnded, untilHolds, untilSeen, untilTurns, untilWhole } from "./waits.ts";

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
      assert.include(failure, `Session ${sessionId}\nTurn 1: ended completed\nTurn 2: runs\n`);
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
          told: (last) => Effect.succeed(`${last} looks`),
          tell: (words) => told.push(words),
        }),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(waiting);

      assert.deepStrictEqual(told, ["This did not come: an answer\nLast seen:\n3 looks"]);
    }),
  );
});

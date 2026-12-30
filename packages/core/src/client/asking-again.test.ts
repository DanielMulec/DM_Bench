import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, SubscriptionRef } from "effect";
import { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";

import { SendRefused } from "../shapes.ts";
import { askAgainOnceBack } from "./asking-again.ts";
import { WentOut } from "./connection.ts";

const lost = new RpcClientError.RpcClientError({
  reason: new Socket.SocketCloseError({ code: 1006 }),
});
const unreadable = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({ message: "Not read.", cause: undefined }),
});
const refused = new SendRefused({ reason: "noHarness", message: "No Harness." });

type Failure = RpcClientError.RpcClientError | SendRefused;

/** A request to a Host the test plays, which goes out from the time given by its number on. */
const requestTo = Effect.fnUntraced(function* ({ goesOutFrom } = { goesOutFrom: 1 }) {
  const connectionOpen = yield* SubscriptionRef.make(true);
  const answers: Array<Deferred.Deferred<string, Failure>> = [];
  const seen = { asked: 0, calledBack: 0, waitsOver: 0 };
  const ask = Effect.gen(function* () {
    seen.asked += 1;
    const answer = yield* Deferred.make<string, Failure>();
    answers.push(answer);
    if (seen.asked >= goesOutFrom) {
      (yield* WentOut)();
    }
    return yield* Deferred.await(answer);
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        seen.calledBack += 1;
      }),
    ),
  );
  const asking = yield* Effect.forkChild(
    askAgainOnceBack({
      ask,
      connectionOpen,
      onWaitOver: Effect.sync(() => {
        seen.waitsOver += 1;
      }),
    }),
    { startImmediately: true },
  );
  const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
  const answerLast = (answer: Exit.Exit<string, Failure>) =>
    Effect.andThen(
      Effect.suspend(() => {
        const last = answers.at(-1);
        return last === undefined ? Effect.die("Nothing was asked.") : Deferred.done(last, answer);
      }),
      settle,
    );
  const connection = (open: boolean) =>
    Effect.andThen(SubscriptionRef.set(connectionOpen, open), settle);
  return {
    seen,
    answerLast,
    connection,
    lose: Effect.andThen(connection(false), answerLast(Exit.fail(lost))),
    isOver: Effect.sync(() => asking.pollUnsafe() !== undefined),
    outcome: Effect.map(Effect.exit(Fiber.join(asking)), (exit) =>
      Exit.match(exit, {
        onFailure: (cause) => {
          const [reason] = cause.reasons;
          return reason?._tag === "Fail" ? reason.error._tag : reason?._tag;
        },
        onSuccess: (answer) => answer,
      }),
    ),
  };
});

describe("asking the Host again once a lost connection is back", () => {
  it.effect("gives the answer, and a refusal, and asks once", () =>
    Effect.gen(function* () {
      const accepted = yield* requestTo();
      yield* accepted.answerLast(Exit.succeed("Done."));
      const turnedDown = yield* requestTo();
      yield* turnedDown.answerLast(Exit.fail(refused));

      assert.strictEqual(yield* accepted.outcome, "Done.");
      assert.strictEqual(yield* turnedDown.outcome, "SendRefused");
      assert.deepStrictEqual(
        [accepted.seen, turnedDown.seen],
        Array.from({ length: 2 }, () => ({ asked: 1, calledBack: 0, waitsOver: 0 })),
      );
    }),
  );

  it.effect("is unanswered after 30 s and not before, and is not called back from the Host", () =>
    Effect.gen(function* () {
      const { isOver, outcome, seen } = yield* requestTo();

      yield* TestClock.adjust(29_999);
      assert.isFalse(yield* isOver);
      yield* TestClock.adjust(1);

      assert.strictEqual(yield* outcome, "Unanswered");
      assert.deepStrictEqual(seen, { asked: 1, calledBack: 0, waitsOver: 1 });
    }),
  );

  it.effect("goes out twice more at most, each time once the connection is back", () =>
    Effect.gen(function* () {
      const { connection, lose, outcome, seen } = yield* requestTo();
      const asked: Array<number> = [];
      for (const _ of [1, 2, 3]) {
        yield* lose;
        asked.push(seen.asked);
        yield* connection(true);
        asked.push(seen.asked);
      }

      assert.deepStrictEqual(asked, [1, 2, 2, 3, 3, 3]);
      assert.strictEqual(yield* outcome, "Unanswered");
    }),
  );

  it.effect("waits 30 s anew each time it goes out", () =>
    Effect.gen(function* () {
      const { answerLast, connection, isOver, lose, outcome, seen } = yield* requestTo();
      yield* TestClock.adjust("20 seconds");
      yield* lose;
      yield* connection(true);
      yield* TestClock.adjust("29 seconds");

      assert.isFalse(yield* isOver);
      assert.strictEqual(seen.waitsOver, 0);
      yield* answerLast(Exit.succeed("Done."));
      assert.strictEqual(yield* outcome, "Done.");
      assert.strictEqual(seen.asked, 2);
    }),
  );

  it.effect(
    "tells that the wait is over while the connection is lost, and goes out once back",
    () =>
      Effect.gen(function* () {
        const { answerLast, connection, isOver, lose, outcome, seen } = yield* requestTo();
        yield* lose;
        yield* TestClock.adjust("30 seconds");
        assert.isFalse(yield* isOver);
        assert.deepStrictEqual(seen, { asked: 1, calledBack: 0, waitsOver: 1 });

        yield* TestClock.adjust("5 minutes");
        yield* connection(true);
        yield* answerLast(Exit.succeed("Done."));

        assert.strictEqual(yield* outcome, "Done.");
        assert.strictEqual(seen.asked, 2);
      }),
  );

  it.effect("was never sent when it did not go out within 30 s, and does not go out later", () =>
    Effect.gen(function* () {
      const { connection, isOver, lose, outcome, seen } = yield* requestTo({ goesOutFrom: 9 });
      yield* TestClock.adjust("10 seconds");
      yield* lose;
      yield* connection(true);
      assert.strictEqual(seen.asked, 2);
      yield* TestClock.adjust("19 seconds");
      assert.isFalse(yield* isOver);
      yield* TestClock.adjust("1 second");

      assert.strictEqual(yield* outcome, "NeverSent");
      yield* connection(false);
      yield* connection(true);
      assert.deepStrictEqual(seen, { asked: 2, calledBack: 1, waitsOver: 0 });
    }),
  );

  it.effect("has its 30 s and its two more times from when it first goes out", () =>
    Effect.gen(function* () {
      const { connection, isOver, lose, outcome, seen } = yield* requestTo({ goesOutFrom: 2 });
      yield* TestClock.adjust("20 seconds");
      for (const _ of [1, 2, 3]) {
        yield* lose;
        yield* connection(true);
      }
      assert.strictEqual(seen.asked, 4);
      yield* TestClock.adjust("29 seconds");
      assert.isFalse(yield* isOver);

      yield* TestClock.adjust("1 second");

      assert.strictEqual(yield* outcome, "Unanswered");
    }),
  );

  it.effect("is unanswered at once when it went out and what came back cannot be read", () =>
    Effect.gen(function* () {
      const { answerLast, outcome } = yield* requestTo();

      yield* answerLast(Exit.fail(unreadable));

      assert.strictEqual(yield* outcome, "Unanswered");
    }),
  );
});

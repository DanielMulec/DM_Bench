import { assert, describe, it } from "@effect/vitest";
import { Clock, DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";

import type { Migration } from "./database/database.ts";
import { coreMigrations } from "./host.ts";
import { OwedWork } from "./owed-work.ts";
import { SessionRecords } from "./session-records.ts";
import type { ToContinue } from "./session-records/cut-turns.ts";
import { ConversationGone, HarnessMissing, NotSignedIn, UsageLimit } from "./shapes.ts";
import type { SessionId } from "./shapes.ts";
import { inDatabase, knownOf } from "./test-support/client-requests.ts";
import {
  continuationsOwed,
  endsWithContinuations,
  goingOn,
  isOwed,
  putBackOnTheList,
} from "./test-support/continuations.ts";
import {
  assertBegunUnhanded,
  betweenTwoTries,
  expectedContinuationStartLimit,
  failedFor,
  hostNow,
  killedWhileATurnRuns,
  leftAlone,
  owedFor,
  rightBefore,
  severalKilled,
  untilItsNextTryWaits,
  waitingAtAGate,
  waitingForALaterTry,
} from "./test-support/cut-turns.ts";
import { heldDatabase } from "./test-support/held-database.ts";
import { killableHost } from "./test-support/host-process.ts";
import { servicesOn } from "./test-support/host-services.ts";
import { queue } from "./test-support/queues.ts";
import {
  breaksUnread,
  hostOfItsOwn,
  newSession,
  send,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";

/** Has no wait for a next try be saved from now on, so that a kill of the Host comes before that. */
const saveNoWait = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.exec(`UPDATE owed_work SET available_at = NULL;
               CREATE TRIGGER no_wait_is_saved BEFORE UPDATE ON owed_work
                 WHEN NEW.available_at IS NOT NULL
                 BEGIN SELECT RAISE(ABORT, 'The test saves no wait.'); END`),
  );

/** Has each try fail from now on before it has a Turn. */
const beginNoTurn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.exec(`CREATE TRIGGER no_turn_begins BEFORE INSERT ON owed_work WHEN NEW.kind = 'handOver'
               BEGIN SELECT RAISE(ABORT, 'The test begins no Turn.'); END`),
  );

/** Leaves the Session's piece as a crash does in the try after 60 s, before that has a Turn. */
const cutInTheTryAfter60s = (dataFolder: string, sessionId: SessionId) => {
  inDatabase(dataFolder, (db) =>
    db
      .prepare(
        `UPDATE owed_work SET tries = 1, available_at = NULL,
           piece = json_set(piece, '$.later', 0, '$.turn', NULL)
         WHERE session_id = ? AND kind = 'continueTurn'`,
      )
      .run(sessionId),
  );
  const left = continuationsOwed(dataFolder, sessionId);
  assert.deepStrictEqual(
    left.map(({ availableAt, later, tries, turn }) => [later, tries, turn, availableAt]),
    [[0, 1, null, null]],
  );
  return left;
};

const failuresAt = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT ended_at FROM turns WHERE end_reason = 'failed' ORDER BY rowid").all(),
  ).map((turn) => Number(turn["ended_at"]));

describe("a later try of a continuation", { timeout: 60_000 }, () => {
  it.effect(
    "is made once after its 60 s however often the Host starts meanwhile, and the last after 180 s more",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { nextTry: first, stopHost } = yield* waitingForALaterTry(dataFolder, sessionId);
        yield* stopHost;
        const [before] = continuationsOwed(dataFolder, sessionId);
        for (let restart = 0; restart < 6; restart += 1) {
          const { client, stopHost: stopAgain } = yield* hostOfItsOwn(
            warmAdapterFixture(),
            dataFolder,
          );
          yield* untilItsNextTryWaits(client, dataFolder, sessionId);
          yield* stopAgain;
        }
        const [after] = continuationsOwed(dataFolder, sessionId);

        const going = goingOn(warmAdapterFixture(), breaksUnread);
        const { client } = yield* hostOfItsOwn(going, dataFolder);
        const afterTheRestarts = yield* untilItsNextTryWaits(client, dataFolder, sessionId);
        const early = yield* rightBefore(afterTheRestarts, going.asked);
        yield* TestClock.adjust("1 milli");
        yield* untilSeen(client, () => going.asked.length === 1);
        yield* untilEnded(client, sessionId, 4);
        const last = yield* untilItsNextTryWaits(client, dataFolder, sessionId);
        const whileItWaits = yield* rightBefore(last, going.asked);
        yield* TestClock.adjust("1 milli");
        yield* untilSeen(client, () => going.asked.length === 2);
        yield* untilEnded(client, sessionId, 5);
        yield* untilSeen(client, () => !isOwed(dataFolder, sessionId));
        yield* TestClock.adjust("1 hour");
        yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(after, before);
        assert.deepStrictEqual([before?.later, before?.tries], [0, 0]);
        assert.strictEqual(afterTheRestarts.at, first.at);
        assert.strictEqual(last.at, first.at + 180_000);
        assert.deepStrictEqual([early, whileItWaits, going.asked.length], [0, 1, 2]);
      }),
  );

  for (const [wait, laterTries] of [
    ["60 s", 0],
    ["180 s", 1],
  ] as const) {
    it.effect(
      `after ${wait} that a kill of the Host cut before its message was handed over is not made again`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
          const { stopHost } = yield* waitingForALaterTry(dataFolder, sessionId, laterTries);
          yield* stopHost;
          inDatabase(dataFolder, (db) => db.exec("UPDATE owed_work SET available_at = 0"));
          const { kill, untilTrustAsked } = yield* killableHost(
            dataFolder,
            "whatComesBeforeAStream",
          );
          yield* untilTrustAsked;
          assertBegunUnhanded(dataFolder, sessionId);
          yield* kill;

          const going = goingOn(warmAdapterFixture(), breaksUnread);
          const { client: back } = yield* hostNow(going, dataFolder);
          if (laterTries === 0) {
            const startedAt = yield* Clock.currentTimeMillis;
            const last = yield* untilItsNextTryWaits(back, dataFolder, sessionId);
            assert.strictEqual(last.at, startedAt + 180_000);
            assert.strictEqual(yield* rightBefore(last, going.asked), 0);
            yield* TestClock.adjust("1 milli");
            yield* untilSeen(back, () => going.asked.length === 1);
          }
          yield* untilSeen(back, () => !isOwed(dataFolder, sessionId));
          yield* TestClock.adjust("1 hour");
          yield* wholeOf(back, sessionId);

          assert.lengthOf(going.asked, laterTries === 0 ? 1 : 0);
        }),
    );
  }

  const fourTriesMade = Effect.fnUntraced(function* (dataFolder: string, sessionId: SessionId) {
    const going = goingOn(warmAdapterFixture(), breaksUnread);
    const { client, stopHost } = yield* hostNow(going, dataFolder);
    yield* untilDoneOnTheClock(client, () => going.asked.length === 4);
    yield* untilItsNextTryWaits(client, dataFolder, sessionId);
    return { stopHost };
  });

  it.effect(
    "waits its 180 s from the Host's start where a kill came before the last try had a Turn",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { stopHost } = yield* waitingForALaterTry(dataFolder, sessionId);
        yield* stopHost;
        const [due = assert.fail("None is owed.")] = continuationsOwed(dataFolder, sessionId);
        saveNoWait(dataFolder);
        beginNoTurn(dataFolder);
        const { client, kill } = yield* killableHost(dataFolder, "theContinuationNeverRead");
        yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
        yield* kill;
        const [left] = continuationsOwed(dataFolder, sessionId);
        inDatabase(dataFolder, (db) =>
          db.exec("DROP TRIGGER no_wait_is_saved; DROP TRIGGER no_turn_begins"),
        );

        const going = goingOn(warmAdapterFixture(), worksOn);
        const { client: back } = yield* hostNow(going, dataFolder);
        const startedAt = yield* Clock.currentTimeMillis;
        const last = yield* untilItsNextTryWaits(back, dataFolder, sessionId);

        assert.deepStrictEqual(left, { ...due, tries: 1, availableAt: null });
        assert.strictEqual(last.at, startedAt + 180_000);
        assert.lengthOf(going.asked, 0);
      }),
  );

  it.effect("waits its 180 s from the failure of one that came to no Turn as the Host ran", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { asked, client, nextTry } = yield* waitingForALaterTry(dataFolder, sessionId);
      beginNoTurn(dataFolder);
      yield* TestClock.setTime(nextTry.at);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.later === 1);
      const last = yield* untilItsNextTryWaits(client, dataFolder, sessionId);

      assert.strictEqual(last.at, nextTry.at + 180_000);
      assert.lengthOf(asked, 5);
    }),
  );

  it.effect(
    "waits its 180 s from the Host's start also where such a one first waits behind older ones for a place",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessions } = yield* severalKilled(expectedContinuationStartLimit + 1);
        const youngest = sessions.at(-1) ?? assert.fail("None was cut.");
        const atTheGate = waitingAtAGate();
        const { client, stopHost } = yield* hostNow(atTheGate.going, dataFolder);
        yield* untilSeen(client, () => atTheGate.came() === expectedContinuationStartLimit);
        yield* stopHost;
        const left = cutInTheTryAfter60s(dataFolder, youngest);

        const going = goingOn(warmAdapterFixture(), takenInSilence);
        const { client: back } = yield* hostNow(going, dataFolder);
        const startedAt = yield* Clock.currentTimeMillis;
        yield* untilSeen(back, () => going.asked.length === expectedContinuationStartLimit);
        yield* TestClock.adjust("29 seconds");
        yield* back.DescribeHost();
        const whileItWaits = continuationsOwed(dataFolder, youngest);
        yield* untilDoneOnTheClock(
          back,
          () => continuationsOwed(dataFolder, youngest)[0]?.later === 1,
        );
        const placeFrom = yield* Clock.currentTimeMillis;
        const last = yield* untilItsNextTryWaits(back, dataFolder, youngest);

        assert.deepStrictEqual(whileItWaits, left);
        assert.isAtLeast(placeFrom, startedAt + 30_000);
        assert.strictEqual(last.at, startedAt + 180_000);
        assert.lengthOf(going.asked, expectedContinuationStartLimit);
      }),
  );

  it.effect("waits its 180 s from the Host's start also where that takes a while", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const atTheGate = waitingAtAGate();
      const { client, stopHost } = yield* hostNow(atTheGate.going, dataFolder);
      yield* untilSeen(client, () => atTheGate.came() === 1);
      yield* stopHost;
      cutInTheTryAfter60s(dataFolder, sessionId);
      const startedAt = new Array<number>();
      const takesAWhile: Migration = {
        id: coreMigrations.length + 1,
        name: "a test has the start take 5 s",
        up: Effect.gen(function* () {
          startedAt.push(yield* Clock.currentTimeMillis);
          yield* TestClock.adjust("5 seconds");
        }),
      };

      const going = goingOn(warmAdapterFixture(), worksOn);
      const { client: back } = yield* hostNow(going, dataFolder, [...coreMigrations, takesAWhile]);
      const upAt = yield* Clock.currentTimeMillis;
      const last = yield* untilItsNextTryWaits(back, dataFolder, sessionId);

      assert.deepStrictEqual(startedAt, [upAt - 5000]);
      assert.strictEqual(last.at, upAt - 5000 + 180_000);
      assert.lengthOf(going.asked, 0);
    }),
  );

  for (const [lastTry, untilRightBefore, later, wait] of [
    ["the fifth", fourTriesMade, 0, 60_000],
    ["the one after 60 s", waitingForALaterTry, 1, 180_000],
  ] as const) {
    for (const [down, downFor] of [
      ["shorter", 40_000],
      ["longer", 3_600_000],
    ] as const) {
      it.effect(
        `waits its ${wait / 1000} s from the failure of ${lastTry}, right after which the Host was killed, for a ${down} time`,
        () =>
          Effect.gen(function* () {
            const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
            const { stopHost } = yield* untilRightBefore(dataFolder, sessionId);
            yield* stopHost;
            const [due] = continuationsOwed(dataFolder, sessionId);
            const failuresBefore = failuresAt(dataFolder).length;
            saveNoWait(dataFolder);
            const { client, kill } = yield* killableHost(dataFolder, "theContinuationNeverRead");
            yield* untilSeen(client, () => failuresAt(dataFolder).length > failuresBefore);
            yield* kill;
            const failedAt = failuresAt(dataFolder).at(-1) ?? assert.fail("It did not fail.");
            const [left] = continuationsOwed(dataFolder, sessionId);
            inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_wait_is_saved"));

            const going = goingOn(warmAdapterFixture(), worksOn);
            yield* TestClock.setTime(failedAt + downFor);
            const { client: back } = yield* hostOfItsOwn(going, dataFolder);
            if (downFor < wait) {
              const next = yield* untilItsNextTryWaits(back, dataFolder, sessionId);
              assert.strictEqual(next.at, failedAt + wait);
              assert.strictEqual(continuationsOwed(dataFolder, sessionId)[0]?.later, later);
              assert.strictEqual(yield* rightBefore(next, going.asked), 0);
              yield* TestClock.adjust("1 milli");
            }
            yield* untilSeen(back, () => going.asked.length === 1);

            assert.deepStrictEqual(
              [left?.later, left?.tries, left?.availableAt],
              [due?.later, (due?.tries ?? 0) + 1, null],
            );
          }),
      );
    }
  }
});

describe("a continuation still on the list after a crash", { timeout: 60_000 }, () => {
  for (const stopReason of [
    new UsageLimit({ resetsAt: DateTime.makeUnsafe(1_800_000_000_000) }),
    new NotSignedIn(),
    new HarnessMissing(),
    new ConversationGone(),
  ]) {
    it.effect(`is not tried again where its Turn failed for ${stopReason._tag}`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const going = goingOn(warmAdapterFixture(), failedFor(stopReason));
        const { client, stopHost } = yield* hostNow(going, dataFolder);
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;
        putBackOnTheList(dataFolder, sessionId, owedFor(whole.turns[1]));

        assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
          asked: 0,
          ends: endsWithContinuations(whole),
        });
      }),
    );
  }

  it.effect("is off the list in the save of an end that every start would meet again", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const database = heldDatabase();
      const { came, going, open } = waitingAtAGate(1, failedFor(new NotSignedIn()));
      const { client } = yield* hostNow(going, dataFolder, database.migrations);
      yield* untilSeen(client, () => came() === 1);
      assertBegunUnhanded(dataFolder, sessionId);
      const { letGo, letOneThrough } = yield* database.hold;
      yield* open;
      const hasFailed = () =>
        inDatabase(dataFolder, (db) =>
          db.prepare("SELECT 1 FROM turns WHERE stop_reason IS NOT NULL").all(),
        ).length === 1;
      const steps = Effect.repeat(letOneThrough, { until: hasFailed, times: 1000 });
      yield* steps;
      const owedAsItFailed = isOwed(dataFolder, sessionId);
      yield* letGo;

      assert.isTrue(hasFailed());
      assert.isFalse(owedAsItFailed);
    }),
  );

  it.effect("is not handed over again where a Harness was handed its message", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const going = goingOn(warmAdapterFixture(), takenInSilence);
      const { client, stopHost } = yield* hostNow(going, dataFolder);
      yield* untilTurns(client, sessionId, 3);
      yield* untilSeen(client, () => going.asked.length === 1);
      const whole = yield* wholeOf(client, sessionId);
      yield* stopHost;
      yield* leftAlone(dataFolder, sessionId);
      const [{ message } = assert.fail("None went on.")] = going.asked;
      const known = knownOf(dataFolder, message.id);
      putBackOnTheList(dataFolder, sessionId, owedFor(whole.turns[1]));

      assert.strictEqual(known, "possibly handed over");
      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped", "goes on: hostStopped"],
      });
    }),
  );
});

describe("a continuation whose message a Harness was handed", { timeout: 60_000 }, () => {
  it.effect("is not handed over again after a kill of the Host that left it on the list", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { client, kill, untilContinuationHanded } = yield* killableHost(
        dataFolder,
        "theContinuationTakenInSilence",
      );
      yield* untilContinuationHanded;
      const whole = yield* wholeOf(client, sessionId);
      yield* kill;
      const [owed = assert.fail("None is owed.")] = continuationsOwed(dataFolder, sessionId);
      const message = whole.items.find(({ content }) => content._tag === "ContinuationMessage");

      assert.deepStrictEqual([owed.tries, owed.turn], [1, whole.turns[2]?.id]);
      assert.strictEqual(
        knownOf(dataFolder, message?.id ?? assert.fail("None went on.")),
        "possibly handed over",
      );
      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped", "goes on: hostStopped"],
      });
    }),
  );
});

describe("the Turn that the Host's start goes on with", { timeout: 60_000 }, () => {
  it.effect("is none where only one before the Session's newest was left open", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder, "theClock");
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, "And again.");
      yield* untilEnded(client, sessionId, 2);
      yield* kill;
      inDatabase(dataFolder, (db) =>
        db.exec(`UPDATE turns SET end_reason = NULL, ended_at = NULL
                 WHERE rowid = (SELECT MIN(rowid) FROM turns)`),
      );
      const found = new Array<ToContinue["_tag"]>();
      yield* Effect.gen(function* () {
        const [records] = yield* Effect.all([SessionRecords, OwedWork]);
        yield* records.closeLeftOpen({
          secondSnapshots: () => Effect.void,
          sessionsToGoOn: Effect.succeed([]),
          continuation: (_, { _tag }) => Effect.sync(() => found.push(_tag)),
        });
      }).pipe(
        Effect.provide(servicesOn(warmAdapterFixture().module.harnessAdapter(), dataFolder)),
        Effect.scoped,
      );

      assert.deepStrictEqual(found, ["AsBefore"]);
    }),
  );
});

const cutInARow = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    Number(
      db.prepare("SELECT continuations_cut FROM sessions WHERE id = ?").get(sessionId)?.[
        "continuations_cut"
      ],
    ),
  );

describe("the count of continuations that crashes cut in a row", { timeout: 60_000 }, () => {
  const cutByOneCrash = Effect.fnUntraced(function* () {
    const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
    const { client, kill } = yield* killableHost(dataFolder, "theContinuation");
    yield* untilTurns(client, sessionId, 3);
    yield* untilSeen(client, () =>
      inDatabase(
        dataFolder,
        (db) =>
          db
            .prepare(
              `SELECT 1 FROM session_items i JOIN message_hand_overs h ON h.item_id = i.id
                 WHERE i.kind = 'ContinuationMessage' AND h.confirmed_at IS NOT NULL`,
            )
            .all().length === 1,
      ),
    );
    yield* kill;
    return { dataFolder, sessionId };
  });

  it.effect("starts anew as a Turn completes", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* cutByOneCrash();
      const { going, open } = waitingAtAGate();
      const { client, stopHost } = yield* hostNow(going, dataFolder);
      const before = cutInARow(dataFolder, sessionId);
      yield* open;
      yield* untilTurns(client, sessionId, 4);
      const whileItRuns = cutInARow(dataFolder, sessionId);
      yield* stopHost;
      const { client: back } = yield* hostNow(warmAdapterFixture(), dataFolder);
      yield* untilEnded(back, sessionId, 5);

      assert.deepStrictEqual([before, whileItRuns], [1, 1]);
      assert.strictEqual(cutInARow(dataFolder, sessionId), 0);
    }),
  );

  for (const [how, sends] of [
    ["sent", send],
    ["queued", queue],
  ] as const) {
    it.effect(`starts anew as a message of the user's is ${how}, before any Turn completes`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* cutByOneCrash();
        const { client } = yield* hostNow(goingOn(warmAdapterFixture(), worksOn), dataFolder);
        yield* untilTurns(client, sessionId, 4);
        const before = cutInARow(dataFolder, sessionId);
        yield* sends(client, sessionId, worksOn);

        assert.strictEqual(before, 1);
        assert.strictEqual(cutInARow(dataFolder, sessionId), 0);
      }),
    );
  }

  it.effect("leaves out one whose message no Harness read, between whose tries a crash came", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      for (let crashes = 0; crashes < 3; crashes += 1) {
        const { stopHost } = yield* betweenTwoTries(dataFolder, sessionId);
        yield* stopHost;
        inDatabase(dataFolder, (db) =>
          db.exec(`UPDATE host_runs SET stopped_cleanly = 0;
                     UPDATE owed_work SET available_at = NULL`),
        );
      }
      const { client } = yield* hostNow(waitingAtAGate().going, dataFolder);
      const counted = cutInARow(dataFolder, sessionId);
      const whole = yield* wholeOf(client, sessionId);

      assert.strictEqual(counted, 0);
      assert.isTrue(isOwed(dataFolder, sessionId));
      assert.deepStrictEqual(endsWithContinuations(whole), ["completed", "hostStopped"]);
    }),
  );
});

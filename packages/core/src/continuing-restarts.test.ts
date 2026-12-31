/**
 * What a continuation keeps over the Host's restarts (#108): its tries and its waits, that it is over, and
 * how many of a Session crashes cut in a row.
 */
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";

import type { HostClient } from "./client/connection.ts";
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
  betweenTwoTries,
  failedFor,
  hostNow,
  killedWhileATurnRuns,
  leftAlone,
  owedFor,
  waitingAtAGate,
  waitingForALaterTry,
} from "./test-support/cut-turns.ts";
import { heldDatabase } from "./test-support/held-database.ts";
import { killableHost } from "./test-support/host-process.ts";
import { servicesOn } from "./test-support/host-services.ts";
import { queue } from "./test-support/queues.ts";
import {
  breaksUnread,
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

const askedAfter = Effect.fnUntraced(function* (
  client: HostClient,
  going: ReturnType<typeof goingOn>,
  time: `${number} seconds`,
) {
  yield* TestClock.adjust(time);
  yield* client.DescribeHost();
  yield* client.DescribeHost();
  return going.asked.length;
});

describe("a later try of a continuation", { timeout: 60_000 }, () => {
  it.effect(
    "is made once after its 60 s however often the Host starts meanwhile, and the last after 180 s more",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { stopHost } = yield* waitingForALaterTry(dataFolder, sessionId);
        yield* stopHost;
        const [before] = continuationsOwed(dataFolder, sessionId);
        for (let restart = 0; restart < 6; restart += 1) {
          const { client, stopHost: stopAgain } = yield* hostNow(warmAdapterFixture(), dataFolder);
          yield* client.DescribeHost();
          yield* stopAgain;
        }
        const [after] = continuationsOwed(dataFolder, sessionId);

        const going = goingOn(warmAdapterFixture(), breaksUnread);
        const { client } = yield* hostNow(going, dataFolder);
        const early = yield* askedAfter(client, going, "30 seconds");
        yield* untilDoneOnTheClock(client, () => going.asked.length === 1);
        yield* untilEnded(client, sessionId, 4);
        const whileItWaits = yield* askedAfter(client, going, "179 seconds");
        yield* untilDoneOnTheClock(client, () => going.asked.length === 2);
        yield* untilEnded(client, sessionId, 5);
        const inTheEnd = yield* askedAfter(client, going, "3600 seconds");

        assert.deepStrictEqual(after, before);
        assert.deepStrictEqual([before?.later, before?.tries], [0, 0]);
        assert.deepStrictEqual([early, whileItWaits, inTheEnd], [0, 1, 2]);
        assert.isFalse(isOwed(dataFolder, sessionId));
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
          const { client, kill } = yield* killableHost(dataFolder, "whatComesBeforeAStream");
          yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
          yield* kill;

          const going = goingOn(warmAdapterFixture(), breaksUnread);
          const { client: back } = yield* hostNow(going, dataFolder);
          const early = yield* askedAfter(back, going, "179 seconds");
          yield* askedAfter(back, going, "10 seconds");
          const inTheEnd = yield* askedAfter(back, going, "3600 seconds");

          assert.deepStrictEqual([early, inTheEnd], [0, laterTries === 0 ? 1 : 0]);
          assert.isFalse(isOwed(dataFolder, sessionId));
        }),
    );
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
      const { going, open } = waitingAtAGate(1, failedFor(new NotSignedIn()));
      const { client } = yield* hostNow(going, dataFolder, database.migrations);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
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

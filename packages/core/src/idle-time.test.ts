import { assert, describe, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, Queue, Semaphore, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport } from "./harness-contract.ts";
import { databaseFileName } from "./host.ts";
import { sweepIdleStreams } from "./sending/idle-sweep.ts";
import { runStream } from "./sending/open-streams.ts";
import { giveTurn, newStream } from "./sending/stream-state.ts";
import type { StreamTurn } from "./sending/stream-state.ts";
import type { SendingState } from "./sending/state.ts";
import { SessionId, SessionItemId, TurnId } from "./shapes.ts";
import type { IdleTime } from "./shapes.ts";
import {
  hostOfItsOwn,
  isOpen,
  newSession,
  send,
  throwawayDataFolder,
  toMillis,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
} from "./test-support/warm-streams.ts";

/** A new Session whose first Turn has ended, its stream left open. */
const idleSession = Effect.fnUntraced(function* (client: HostClient) {
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  return sessionId;
});

/** The clock up to `minutes` and `seconds` after the Host's start, where the Host started at 0. */
const toMinutes = (minutes: number, seconds = 0) =>
  toMillis(Duration.toMillis(Duration.sum(Duration.minutes(minutes), Duration.seconds(seconds))));

/** Runs SQL on the Host's database beside the Host, as something outside DM Bench could. */
const onTheDatabase = (dataFolder: string, statement: string) =>
  Effect.sync(() => {
    const db = new DatabaseSync(join(dataFolder, databaseFileName));
    try {
      db.exec(statement);
    } finally {
      db.close();
    }
  });

/**
 * Takes `table` away from the Host's database a minute after a Session's Turn ended, and back at
 * 36 minutes: the stream is open at 35, past its 30 minutes, and at 39:59, and ended at 40.
 */
const idleWhileTableAway = (table: string) =>
  Effect.gen(function* () {
    const fixture = warmAdapterFixture();
    const dataFolder = yield* throwawayDataFolder;
    const { client } = yield* hostOfItsOwn(fixture, dataFolder);
    yield* toMinutes(0, 1);
    yield* idleSession(client);

    yield* toMinutes(1);
    yield* onTheDatabase(dataFolder, `ALTER TABLE ${table} RENAME TO ${table}_away`);
    yield* toMinutes(35);
    const whileAway = yield* isOpen(client, fixture);
    yield* toMinutes(36);
    yield* onTheDatabase(dataFolder, `ALTER TABLE ${table}_away RENAME TO ${table}`);
    yield* toMinutes(39, 59);
    const beforeTheNextLook = yield* isOpen(client, fixture);
    yield* toMinutes(40);
    yield* untilSeen(client, () => fixture.seen.open === 0);

    assert.isTrue(whileAway);
    assert.isTrue(beforeTheNextLook);
  });

/** A stream whose Turn ended at the clock's start and that is open, as the sweep reads one. */
const idleStreamAtTheStart = () =>
  ({
    phase: "open",
    held: false,
    lastWork: 0,
    turn: { started: { ended: () => true, cutByHost: () => false } },
    endNow: Deferred.makeUnsafe<void>(),
  }) as const;

/**
 * Sweeps one idle stream up to the look at 15 minutes, with the idle time reading as `reads`
 * gives, one by one, and 15 minutes after them; tells whether the sweep had the stream end.
 */
const sweptAtFifteen = (reads: ReadonlyArray<IdleTime>) =>
  Effect.gen(function* () {
    const stream = idleStreamAtTheStart();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, quality/no-chained-type-assertions -- the sweep reads only these three fields and these fields of a stream
    const state = {
      streams: new Map([[SessionId.make(randomUUID()), stream]]),
      taking: yield* Semaphore.make(1),
      records: { openRequestOf: () => Effect.succeedNone },
    } as unknown as SendingState;
    const left = [...reads];
    const idleTime = Effect.sync((): IdleTime => (left.length === 0 ? 15 : (left.shift() ?? null)));
    yield* Effect.forkChild(sweepIdleStreams(state, idleTime));
    yield* TestClock.adjust("15 minutes");
    return { ended: stream.phase !== "open", readsLeft: left.length };
  });

describe("the idle sweep's second read", () => {
  it.effect(
    "keeps a stream past its time when the idle time reads never right before its end, and ends it when it still reads its time",
    () =>
      Effect.gen(function* () {
        // The looks at 5, 10 and 15 minutes read 15 at their start; the one at 15 reads again.
        const turnedNever = yield* sweptAtFifteen([15, 15, 15, null]);
        const stillFifteen = yield* sweptAtFifteen([15, 15, 15, 15]);

        assert.deepStrictEqual(turnedNever, { ended: false, readsLeft: 0 });
        assert.deepStrictEqual(stillFifteen, { ended: true, readsLeft: 0 });
      }),
  );
});

const notAsked = () => assert.fail("The stream asked its Turn for something else.");

/** A Turn as a stream holds it, which counts its saves and ends with the first report it takes. */
const countedTurn = () => {
  const counted = { saves: 0, ended: false };
  const ended = Deferred.makeUnsafe<void>();
  const started: StreamTurn["started"] = {
    id: TurnId.make(randomUUID()),
    take: () =>
      Effect.suspend(() => {
        counted.ended = true;
        return Effect.asVoid(Deferred.succeed(ended, undefined));
      }),
    save: Effect.sync(() => {
      counted.saves += 1;
    }),
    ended: () => counted.ended,
    mayStartAgain: notAsked,
    cutByHost: () => false,
    captureBefore: () => Effect.void,
    afterTheHarness: notAsked,
    closeTasks: notAsked,
    movesOn: notAsked,
    stopBegun: notAsked,
    handing: notAsked,
    neverHanded: notAsked,
    neverRead: notAsked,
    reportedNeverRead: notAsked,
    conversation: notAsked,
    permissionMode: notAsked,
    runsIn: notAsked,
    openRequest: notAsked,
    holdsAnEnd: notAsked,
    answerGiven: notAsked,
    saveAnswer: notAsked,
    noteAnswered: notAsked,
    saveMessage: notAsked,
    stopForHost: notAsked,
  };
  const turn: StreamTurn = {
    started,
    identity: { _tag: "Harness", turn: randomUUID() },
    stopping: false,
    stopHanded: false,
    stopAsked: Deferred.makeUnsafe<void>(),
    retryWithdrawn: false,
    untakenStart: null,
    overtook: false,
    pendingModeRequest: null,
    first: null,
    sentInto: [],
  };
  return { counted, ended, turn };
};

describe("the saves of a stream's text", () => {
  it.effect("run every 400 milliseconds while a Turn runs, and not once in a day without one", () =>
    Effect.gen(function* () {
      const first = countedTurn();
      const second = countedTurn();
      const reports = yield* Queue.unbounded<HarnessReport>();
      const taking = yield* Semaphore.make(1);
      const { module } = warmAdapterFixture();
      const adapter = {
        ...module.harnessAdapter(),
        runTurn: () => ({
          reports: Stream.fromQueue(reports),
          takesTurn: () => Effect.succeed(true),
        }),
      };
      const stream = yield* newStream(first.turn);
      const running = yield* Effect.forkChild(
        runStream(
          stream,
          adapter,
          {
            message: { id: SessionItemId.make(randomUUID()), text: "Hello.", images: [] },
            title: null,
            workingFolder: "/Users/someone/code/app",
            resume: null,
            permissionMode: "askForApproval",
            plan: false,
            picks: {},
            todoList: [],
          },
          {
            whileTaking: (step) => taking.withPermit(step),
            beside: (recording) => Effect.forkChild(recording),
            harnessWait: () => null,
            projectTrustOn: () => Effect.succeed(false),
            harnessStarted: () => Effect.undefined,
            declared: () => Effect.void,
            named: () => Effect.void,
            holdsTheConversation: Effect.void,
            turnSaved: Effect.void,
            hostStops: () => false,
            afterTheSecondSnapshot: Effect.void,
            handOver: () => Effect.succeed(false),
            startNeverRead: (save) => save(Effect.void),
            planApproved: Effect.void,
          },
        ),
      );
      yield* TestClock.adjust("1 second");
      const whileTheFirstRan = first.counted.saves;
      yield* Queue.offer(reports, {
        _tag: "TurnEnded",
        reason: "completed",
        message: null,
        stopReason: null,
        usage: null,
      });
      yield* Deferred.await(first.ended);
      const asItEnded = first.counted.saves;

      yield* TestClock.adjust("1 day");
      const afterADay = first.counted.saves;
      giveTurn(stream, second.turn);
      yield* TestClock.adjust("1 second");
      const whileTheSecondRan = second.counted.saves;
      yield* Fiber.interrupt(running);

      assert.strictEqual(whileTheFirstRan, 2);
      assert.strictEqual(afterADay - asItEnded, 0);
      assert.strictEqual(whileTheSecondRan, 2);
    }),
  );
});

describe("the idle time", () => {
  it.effect(
    "set to 15 minutes, keeps an idle stream at the look after 15 minutes and ends it at the look after 20",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(15);
        const atFifteen = yield* isOpen(client, fixture);
        yield* toMinutes(20);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(atFifteen);
      }),
  );

  it.effect(
    "set to never, keeps an idle stream after a day, and a delete and the Host's stop still end one",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        yield* client.ChangeBenchSettings({ idleTime: null });
        const deleted = yield* idleSession(client);

        yield* toMinutes(24 * 60 + 5);
        const afterADay = yield* isOpen(client, fixture);
        yield* client.DeleteSession({ sessionId: deleted });
        const afterTheDelete = fixture.seen.open;
        yield* idleSession(client);
        yield* toMinutes(24 * 60 + 40);
        const beforeTheStop = yield* isOpen(client, fixture);
        yield* stopHost;

        assert.isTrue(afterADay);
        assert.strictEqual(afterTheDelete, 0);
        assert.isTrue(beforeTheStop);
        assert.strictEqual(fixture.seen.open, 0);
      }),
  );

  it.effect(
    "set shorter while a stream is idle, ends it at the next look at which the new time has passed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(16);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(19, 59);
        const justBefore = yield* isOpen(client, fixture);
        yield* toMinutes(20);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(justBefore);
      }),
  );

  it.effect(
    "set longer while a stream is idle, keeps it past the old time until the look at which the new one has passed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(2);
        yield* client.ChangeBenchSettings({ idleTime: 60 });
        yield* toMinutes(35);
        const pastTheOldTime = yield* isOpen(client, fixture);
        yield* toMinutes(60);
        const atSixty = yield* isOpen(client, fixture);
        yield* toMinutes(65);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(pastTheOldTime);
        assert.isTrue(atSixty);
      }),
  );

  it.effect(
    "set to never while a stream is idle, keeps it; a time set afterwards ends it at the next look at which that time has passed since its last work",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(1);
        yield* client.ChangeBenchSettings({ idleTime: null });
        yield* toMinutes(35);
        const pastThirty = yield* isOpen(client, fixture);
        yield* toMinutes(36);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(39, 59);
        const beforeTheNextLook = yield* isOpen(client, fixture);
        yield* toMinutes(40);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(pastThirty);
        assert.isTrue(beforeTheNextLook);
      }),
  );

  it.effect(
    "that cannot be read at a look ends no stream then, and the looks after it go on once it can be read again",
    () => idleWhileTableAway("bench_settings"),
  );

  it.effect("a look that fails ends nothing, and the looks after it go on", () =>
    idleWhileTableAway("session_items"),
  );
});

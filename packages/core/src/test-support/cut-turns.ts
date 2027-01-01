import { assert } from "@effect/vitest";
import { Clock, Deferred, Effect, Stream } from "effect";
import { TestClock } from "effect/testing";
import { cpus } from "node:os";

import type { HostClient } from "../client/connection.ts";
import type { HarnessReport, TurnStart } from "../harness-contract.ts";
import type { HostOptions } from "../host.ts";
import { NotSignedIn } from "../shapes.ts";
import type { SessionId, SessionItemId, StopReason, Turn } from "../shapes.ts";
import { continuationPieces } from "../sending/continuation-pieces.ts";
import { inDatabase, knownOf } from "./client-requests.ts";
import { continuationsOwed, endsWithContinuations, goingOn, isOwed } from "./continuations.ts";
import { killableHost } from "./host-process.ts";
import { adapterWith } from "./queues.ts";
import {
  breaksUnread,
  hostOfItsOwn,
  newSession,
  notRead,
  requestIdsForMessage,
  send,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./warm-streams.ts";

/** How many continuations are to start at once, told apart from what the Host goes by. */
export const expectedContinuationStartLimit = Math.min(6, cpus().length);

/** As `hostOfItsOwn`, at the time it is: Hosts in processes of their own ran before on the real clock. */
export const hostNow = (
  fixture: ReturnType<typeof adapterWith>,
  dataFolder: string,
  migrations?: HostOptions["migrations"],
) =>
  TestClock.withLive(Clock.currentTimeMillis).pipe(
    Effect.flatMap(TestClock.setTime),
    Effect.andThen(hostOfItsOwn(fixture, dataFolder, migrations)),
  );

export const isConfirmed = (dataFolder: string, id: SessionItemId) => () =>
  knownOf(dataFolder, id) === "confirmed";

export const openRequestsIn = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare(
        `SELECT id FROM session_items
         WHERE session_id = ? AND kind = 'HarnessRequest' AND closing IS NULL ORDER BY position`,
      )
      .all(sessionId),
  ).map((row) => row["id"]);

const sessionIn = (client: HostClient, folder: string) =>
  client.ProjectForFolder({ folder }).pipe(
    Effect.flatMap(({ id }) => client.StartSession({ projectId: id })),
    Effect.map(({ id }) => id),
  );

/**
 * Leaves a Turn running in a Session whose conversation the Turn before it began, with every Harness
 * Request saved that the Turn opens.
 */
export const leaveRunning = Effect.fnUntraced(function* (
  client: HostClient,
  dataFolder: string,
  text: string = worksOn,
  folder?: string,
) {
  const sessionId = yield* folder === undefined ? newSession(client) : sessionIn(client, folder);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  const running = yield* send(client, sessionId, text);
  if (text !== takenInSilence) {
    yield* untilSeen(client, isConfirmed(dataFolder, running));
  }
  const asked = requestIdsForMessage(text);
  yield* untilSeen(client, () => {
    const open = openRequestsIn(dataFolder, sessionId);
    return asked.every((id) => open.includes(id));
  });
  return sessionId;
});

export const killedWhileATurnRuns = Effect.fnUntraced(function* (
  text: string = worksOn,
  folder?: string,
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theClock");
  const sessionId = yield* leaveRunning(client, dataFolder, text, folder);
  yield* kill;
  return { dataFolder, sessionId };
});

export const quitWhileATurnRuns = Effect.fnUntraced(function* (
  text: string = worksOn,
  fixture: ReturnType<typeof adapterWith> = warmAdapterFixture(),
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, stopHost } = yield* hostNow(fixture, dataFolder);
  const sessionId = yield* leaveRunning(client, dataFolder, text);
  yield* stopHost;
  return { dataFolder, sessionId };
});

export const changeSetting = (client: HostClient, on: boolean) =>
  client.ChangeBenchSettings({ continueCutTurns: on });

/** The Session a while after a start in which nothing goes on. */
export const leftAlone = Effect.fnUntraced(function* (dataFolder: string, sessionId: SessionId) {
  const going = goingOn(warmAdapterFixture(), worksOn);
  const { client } = yield* hostNow(going, dataFolder);
  yield* TestClock.adjust("10 minutes");
  const whole = yield* wholeOf(client, sessionId);
  assert.isFalse(isOwed(dataFolder, sessionId));
  return { asked: going.asked.length, ends: endsWithContinuations(whole) };
});

/** Several Sessions, each killed while a Turn of it runs, in the order their Turns were cut. */
export const severalKilled = Effect.fnUntraced(function* (count: number) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theClock");
  const sessions = yield* Effect.forEach(Array.from({ length: count }), () =>
    leaveRunning(client, dataFolder),
  );
  yield* kill;
  return { dataFolder, sessions };
});

/**
 * Waits until the next try of the Session's continuation waits for the time saved for it, which is told
 * with whether it still does.
 */
export const untilItsNextTryWaits = Effect.fnUntraced(function* (
  client: HostClient,
  dataFolder: string,
  sessionId: SessionId,
) {
  const clock = yield* TestClock.testClockWith(Effect.succeed);
  const savedFor = () => continuationsOwed(dataFolder, sessionId)[0]?.availableAt ?? null;
  const waitsUntil = (at: number | null) =>
    clock.stateUnsafe().sleeps.some(([until]) => until === at);
  yield* untilSeen(client, () => waitsUntil(savedFor()));
  const at = savedFor() ?? assert.fail("The next try waits for no time.");
  return { at, stillWaits: () => waitsUntil(at) };
});

/** Whether it still waits right before its time, and what `asked` then holds. */
export const rightBefore = Effect.fnUntraced(function* (
  { at, stillWaits }: Effect.Success<ReturnType<typeof untilItsNextTryWaits>>,
  asked: ReadonlyArray<unknown>,
) {
  yield* TestClock.setTime(at - 1);
  assert.isTrue(stillWaits());
  return asked.length;
});

/** Asserts that one try began whose message has no first mark, with which its Turn would be saved. */
export const assertBegunUnhanded = (dataFolder: string, sessionId: SessionId) => {
  const [owed = assert.fail("None is owed.")] = continuationsOwed(dataFolder, sessionId);
  assert.strictEqual(owed.tries, 1);
  assert.isNotNull(owed.turn);
  assert.deepStrictEqual(
    inDatabase(dataFolder, (db) => db.prepare("SELECT 1 FROM turns WHERE id = ?").all(owed.turn)),
    [],
  );
};

/** A Host that waits for the later tries, the first five and as many of the later ones as told over. */
export const waitingForALaterTry = Effect.fnUntraced(function* (
  dataFolder: string,
  sessionId: SessionId,
  laterTries: 0 | 1 = 0,
) {
  const going = goingOn(warmAdapterFixture(), breaksUnread);
  const { client, stopHost } = yield* hostNow(going, dataFolder);
  yield* untilDoneOnTheClock(client, () => going.asked.length === 5);
  yield* untilEnded(client, sessionId, 3);
  if (laterTries === 1) {
    yield* untilDoneOnTheClock(client, () => going.asked.length === 6, "1 second");
    yield* untilEnded(client, sessionId, 4);
  }
  yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.later === laterTries);
  const nextTry = yield* untilItsNextTryWaits(client, dataFolder, sessionId);
  return { asked: going.asked, client, nextTry, stopHost };
});

/**
 * A Host whose first try to go on no Harness read, on a clock that stands: the next waits for its time,
 * and the stream it goes to has begun and waits for the message.
 */
export const betweenTwoTries = Effect.fnUntraced(function* (
  dataFolder: string,
  sessionId: SessionId,
) {
  let streams = 0;
  const recordTrust = () =>
    Effect.sync(() => {
      streams += 1;
    });
  const going = goingOn(warmAdapterFixture(), breaksUnread, { recordTrust });
  const { client, stopHost } = yield* hostNow(going, dataFolder);
  const isGoOnUnread = () =>
    inDatabase(dataFolder, (db) =>
      db
        .prepare(
          `SELECT 1 FROM session_items i JOIN message_hand_overs h ON h.item_id = i.id
             JOIN turns t ON t.id = i.turn_id
           WHERE i.kind = 'ContinuationMessage' AND h.handing_at IS NULL AND t.end_reason IS NULL`,
        )
        .all(),
    ).length === 1;
  yield* untilSeen(client, () => streams === 2 && isGoOnUnread());
  const nextTry = yield* untilItsNextTryWaits(client, dataFolder, sessionId);
  const whole = yield* wholeOf(client, sessionId);
  assert.deepStrictEqual(endsWithContinuations(whole).at(-1), "goes on: null");
  return { asked: going.asked, client, nextTry, stopHost };
});

/**
 * The stand-in, whose first streams, as many as told, do not start until the gate is open: DM Bench's
 * messages to them wait unhanded. `came` counts the streams that came to the gate, and `left` those that
 * left it before it was open. `letOneThrough` lets the one that came first through, and nobody else.
 */
export const waitingAtAGate = (streams = Infinity, as: Parameters<typeof goingOn>[1] = worksOn) => {
  const gate = Deferred.makeUnsafe<void>();
  const alone = Deferred.makeUnsafe<void>();
  const fixture = warmAdapterFixture();
  let came = 0;
  let left = 0;
  const leaves = Effect.sync(() => {
    left += 1;
  });
  const recordTrust = () =>
    Effect.suspend(() => {
      came += 1;
      if (came > streams) {
        return Effect.void;
      }
      const opens = Deferred.await(gate);
      return Effect.onInterrupt(
        came === 1 ? Effect.raceFirst(opens, Deferred.await(alone)) : opens,
        () => leaves,
      );
    });
  const going = goingOn(fixture, as, { recordTrust });
  const open = Deferred.succeed(gate, undefined);
  const letOneThrough = Deferred.succeed(alone, undefined);
  return { came: () => came, fixture, going, left: () => left, letOneThrough, open };
};

/**
 * The stand-in, whose streams say nothing of the message they were handed until the test has them `settle`
 * it, by their place among those that started: `read`, after which it works on, or `failed` for a reason
 * that every start meets again. `startedIn` names the Session of each stream, in that order.
 */
export const settledByTheTest = (dataFolder: string) => {
  const outcomes = new Array<Deferred.Deferred<"read" | "failed">>();
  const asked = new Array<SessionItemId>();
  const fixture = warmAdapterFixture();
  const { runTurn } = fixture.module.harnessAdapter();
  const { module } = adapterWith(fixture, {
    runTurn: (start, inputs) => {
      const outcome = Deferred.makeUnsafe<"read" | "failed">();
      outcomes.push(outcome);
      asked.push(start.message.id);
      const reports = Stream.unwrap(
        Effect.map(Deferred.await(outcome), (how) =>
          how === "read"
            ? runTurn({ ...start, message: { ...start.message, text: worksOn } }, inputs).reports
            : Stream.fromIterable(failedFor(new NotSignedIn())(start)),
        ),
      );
      return { reports, takesTurn: () => Effect.succeed(false) };
    },
  });
  const sessionOf = (message: SessionItemId) =>
    inDatabase(dataFolder, (db) =>
      db.prepare("SELECT session_id FROM session_items WHERE id = ?").get(message),
    )?.["session_id"];
  return {
    module,
    asked,
    startedIn: () => asked.map(sessionOf),
    settle: (at: number, how: "read" | "failed") =>
      Deferred.succeed(outcomes[at] ?? assert.fail("It did not start."), how),
  };
};

/** The continuation as it was owed for the cut Turn, before any try of it. */
export const owedFor = (cut: Turn | undefined) =>
  continuationPieces.owes({
    cut: cut?.id ?? assert.fail("No Turn was cut."),
    cutAt: 0,
    tasksEnded: false,
    later: null,
    turn: null,
  }).saved;

export const failedFor =
  (stopReason: StopReason) =>
  (start: TurnStart): ReadonlyArray<HarnessReport> => [
    notRead(start.message.id, true),
    { _tag: "TurnEnded", reason: "failed", message: null, stopReason, usage: null },
  ];

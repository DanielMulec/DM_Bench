import { assert, describe, it } from "@effect/vitest";
import { Clock, Deferred, Effect, Fiber, Layer, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";

import type { BenchSettingsStore } from "../bench-settings.ts";
import { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import type { SessionId } from "../shapes.ts";
import { inDatabase, knownOf, newRequestId } from "../test-support/client-requests.ts";
import { continuationsOwed, goingOn, isOwed } from "../test-support/continuations.ts";
import {
  expectedContinuationStartLimit,
  severalKilled,
  waitingAtAGate,
} from "../test-support/cut-turns.ts";
import { servicesOn } from "../test-support/host-services.ts";
import type { Around } from "../test-support/host-services.ts";
import {
  notRead,
  stopHostMovingClock,
  takenInSilence,
  warmAdapterFixture,
} from "../test-support/warm-streams.ts";
import { continuationPieces, oweContinuationOf } from "./continuation-pieces.ts";

const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 10_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* Effect.yieldNow;
  }
});

/**
 * Notes which Sessions' continuations are parked in the line for a place, and which are ended before they
 * are through. Those `heldBefore` never come to the line: they are noted as `heldBack` once they wait there.
 */
const watchedLine = (heldBefore: ReadonlySet<SessionId>) => {
  const parked = new Set<SessionId>();
  const heldBack = new Set<SessionId>();
  const gotAPlace = new Set<SessionId>();
  const ended = new Set<SessionId>();
  const watched = (kind: OwedWorkKind): OwedWorkKind => ({
    ...kind,
    onceThereIsRoom: (sessionId, saved, aTry) => {
      const inItsPlace = Effect.suspend(() => {
        gotAPlace.add(sessionId);
        parked.delete(sessionId);
        return aTry;
      });
      const inLine = heldBefore.has(sessionId)
        ? Effect.never
        : (kind.onceThereIsRoom?.(sessionId, saved, inItsPlace) ?? inItsPlace);
      // The race runs `inLine` until that waits, and only then what notes for what it waits.
      const noted = Effect.suspend(() => {
        if (heldBefore.has(sessionId)) {
          heldBack.add(sessionId);
        } else if (!gotAPlace.has(sessionId)) {
          parked.add(sessionId);
        }
        return Effect.never;
      });
      return Effect.raceFirst(
        Effect.onInterrupt(inLine, () => Effect.sync(() => ended.add(sessionId))),
        noted,
      );
    },
  });
  const list = (owedWork: OwedWork["Service"]): OwedWork["Service"] => ({
    ...owedWork,
    add: (kind) => owedWork.add(kind.name === continuationPieces.name ? watched(kind) : kind),
  });
  return { ended, heldBack, list, parked };
};

/** Sending as the Host's start has it, on a Data Folder that a killed Host left. */
const sendingAfterAKill = Effect.fnUntraced(function* (
  { module }: ReturnType<typeof goingOn>,
  dataFolder: string,
  around: Around,
) {
  const adapter = module.harnessAdapter?.({
    environmentMark: () => ({ capturesBegun: 0 }),
    refreshEnvironment: () => Effect.void,
  });
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(run));
  yield* Effect.flatMap(TestClock.withLive(Clock.currentTimeMillis), TestClock.setTime);
  const services = yield* Layer.build(
    servicesOn(adapter ?? assert.fail("The Slot is empty."), dataFolder, around),
  ).pipe(Scope.provide(run));
  return yield* Effect.gen(function* () {
    const [records, owedWork] = yield* Effect.all([SessionRecords, OwedWork]);
    yield* records.closeLeftOpen({
      secondSnapshots: () => Effect.void,
      sessionsToGoOn: owedWork.sessionsOwed(continuationPieces.name),
      continuation: oweContinuationOf(owedWork),
    });
    yield* owedWork.takeUp;
    return yield* Sending;
  }).pipe(Effect.provideContext(services));
});

const triesOf = (dataFolder: string, sessionId: SessionId) =>
  continuationsOwed(dataFolder, sessionId)[0]?.tries;

/**
 * Sending after a start of the Host that found more cut Sessions than it starts at once: as many wait
 * at the gate, `waiting` is the next in the line and `last` the one behind it.
 */
const withALine = Effect.fnUntraced(function* (which: "parked" | "notYetInLine") {
  const { dataFolder, sessions } = yield* severalKilled(expectedContinuationStartLimit + 2);
  const [waiting = assert.fail("None waits."), last = assert.fail("None is last.")] =
    sessions.slice(expectedContinuationStartLimit);
  const [parked, heldBack] = which === "parked" ? [[waiting, last], []] : [[last], [waiting]];
  const line = watchedLine(new Set(heldBack));
  const gate = waitingAtAGate();
  const sending = yield* sendingAfterAKill(gate.going, dataFolder, { list: line.list });
  yield* until(
    () =>
      gate.came() === expectedContinuationStartLimit &&
      line.parked.size + line.heldBack.size === sessions.length - expectedContinuationStartLimit,
  );
  assert.sameMembers([...line.parked], parked);
  assert.sameMembers([...line.heldBack], heldBack);
  assert.deepStrictEqual(
    sessions.map((id) => triesOf(dataFolder, id)),
    [...sessions.slice(2).map(() => 1), 0, 0],
  );
  return { ...gate, dataFolder, last, line, sending, waiting };
});

const stopped = (sending: Sending["Service"], sessionId: SessionId) =>
  sending.stop({ sessionId, requestId: newRequestId() });
const deleted = (sending: Sending["Service"], sessionId: SessionId) =>
  sending.delete({ sessionId, requestId: newRequestId() });

const assertTheLastGetsTheOnePlaceFreed = Effect.fnUntraced(function* ({
  came,
  dataFolder,
  fixture,
  going,
  last,
  letOneThrough,
  open,
  waiting,
}: Effect.Success<ReturnType<typeof withALine>>) {
  const triesBefore = triesOf(dataFolder, last);
  yield* letOneThrough;
  yield* until(() => came() === expectedContinuationStartLimit + 1);
  assert.deepStrictEqual([triesBefore, triesOf(dataFolder, last)], [0, 1]);
  assert.lengthOf(going.asked, 1);
  assert.isFalse(isOwed(dataFolder, waiting));

  yield* open;
  yield* until(() => going.asked.length === expectedContinuationStartLimit + 1);
  yield* TestClock.adjust("10 minutes");
  assert.lengthOf(going.asked, expectedContinuationStartLimit + 1);
  assert.lengthOf(fixture.starts, expectedContinuationStartLimit + 1);
  assert.isFalse(isOwed(dataFolder, last));
});

describe("a continuation withdrawn before its start has a place", { timeout: 60_000 }, () => {
  for (const [how, withdraw] of [
    ["the user's Stop", stopped],
    ["a delete of its Session", deleted],
  ] as const) {
    it.effect(`by ${how} waits no longer, and the next in line gets the one place freed`, () =>
      Effect.gen(function* () {
        const start = yield* withALine("parked");
        yield* withdraw(start.sending, start.waiting);
        yield* until(() => start.line.ended.has(start.waiting));
        const endedAtOnce = [...start.line.ended];
        const leftTheGate = start.left();
        yield* assertTheLastGetsTheOnePlaceFreed(start);

        assert.deepStrictEqual([endedAtOnce, leftTheGate], [[start.waiting], 0]);
      }),
    );

    it.effect(`by ${how} holds nobody up where it was still to come to the line`, () =>
      Effect.gen(function* () {
        const start = yield* withALine("notYetInLine");
        yield* withdraw(start.sending, start.waiting);
        yield* until(() => start.line.ended.has(start.waiting));
        yield* assertTheLastGetsTheOnePlaceFreed(start);
      }),
    );
  }

  it.effect("by the setting switched off waits no longer, and none starts", () =>
    Effect.gen(function* () {
      const { fixture, going, last, left, line, open, sending, waiting } =
        yield* withALine("parked");
      yield* sending.changeBenchSettings({ continueCutTurns: false });
      yield* until(() => line.ended.has(waiting) && line.ended.has(last));
      yield* until(() => left() === expectedContinuationStartLimit);
      yield* sending.changeBenchSettings({ continueCutTurns: true });
      yield* open;
      yield* TestClock.adjust("10 minutes");

      assert.deepStrictEqual([going.asked, fixture.starts], [[], []]);
    }),
  );
});

/** DM Bench's own settings, whose next reading by Sending waits, once it has read them, for the gate. */
const heldAtItsNextReading = () => {
  const gate = Deferred.makeUnsafe<void>();
  const read = { changesBegun: 0, holds: false, waits: false };
  const settings = (store: BenchSettingsStore["Service"]): BenchSettingsStore["Service"] => ({
    ...store,
    current: Effect.tap(store.current, () => {
      if (!read.holds) {
        return Effect.void;
      }
      read.holds = false;
      read.waits = true;
      return Deferred.await(gate);
    }),
    change: (...asked) =>
      Effect.suspend(() => {
        read.changesBegun += 1;
        return store.change(...asked);
      }),
  });
  return { goesOn: Deferred.succeed(gate, undefined), read, settings };
};

describe("a report that the Harness never read a continuation", { timeout: 60_000 }, () => {
  it.effect(
    "while going on is switched off is saved whole before it is on again, and only then ends the try",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessions } = yield* severalKilled(1);
        const [sessionId = assert.fail("None was cut.")] = sessions;
        const fixture = warmAdapterFixture();
        const going = goingOn(fixture, takenInSilence);
        const { goesOn, read, settings } = heldAtItsNextReading();
        const savedAsItsTryEnds = new Array<unknown>();
        const sending = yield* sendingAfterAKill(going, dataFolder, {
          settings,
          list: (owedWork) => ({
            ...owedWork,
            endRemoved: (id) =>
              Effect.suspend(() => {
                savedAsItsTryEnds.push(saved());
                return owedWork.endRemoved(id);
              }),
          }),
        });
        yield* until(() => going.asked.length === 1);
        const [{ message } = assert.fail("None went on.")] = going.asked;
        const saved = () => ({
          on: inDatabase(dataFolder, (db) =>
            db.prepare("SELECT continue_cut_turns FROM bench_settings").get(),
          )?.["continue_cut_turns"],
          known: knownOf(dataFolder, message.id),
          owed: isOwed(dataFolder, sessionId),
        });
        yield* sending.changeBenchSettings({ continueCutTurns: false });
        read.holds = true;
        yield* Queue.offer(fixture.control, notRead(message.id, true));
        yield* until(() => read.waits);
        const switching = yield* Effect.forkChild(
          sending.changeBenchSettings({ continueCutTurns: true }),
          { startImmediately: true },
        );
        // The fork ran until it had to wait: for the report, or for the database once the change is begun.
        const whileItIsTaken = { ...saved(), changesBegun: read.changesBegun };
        yield* goesOn;
        yield* Fiber.join(switching);
        const after = saved();
        yield* Queue.offer(fixture.control, "ends");
        yield* TestClock.adjust("1 hour");

        assert.deepStrictEqual(whileItIsTaken, {
          on: 0,
          known: "possibly handed over",
          owed: true,
          changesBegun: 1,
        });
        assert.strictEqual(read.changesBegun, 2);
        assert.deepStrictEqual(savedAsItsTryEnds, [
          { on: 0, known: "never handed over", owed: false },
        ]);
        assert.deepStrictEqual(after, { on: 1, known: "never handed over", owed: false });
        assert.lengthOf(going.asked, 1);
      }),
  );
});

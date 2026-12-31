import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { cpus } from "node:os";

import { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import type { SessionId } from "../shapes.ts";
import { newRequestId } from "../test-support/client-requests.ts";
import { continuationsOwed, isOwed } from "../test-support/continuations.ts";
import { severalKilled, waitingAtAGate } from "../test-support/cut-turns.ts";
import { servicesOn } from "../test-support/host-services.ts";
import { stopHostMovingClock } from "../test-support/warm-streams.ts";
import { continuationPieces, oweContinuationOf } from "./continuation-pieces.ts";

const atOnce = Math.min(6, cpus().length);

const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 10_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* Effect.yieldNow;
  }
});

/** Notes which Sessions' continuations come for a place, and which are ended before they are through. */
const watchedLine = (heldBefore: ReadonlySet<SessionId>) => {
  const came = new Set<SessionId>();
  const ended = new Set<SessionId>();
  const watched = (kind: OwedWorkKind): OwedWorkKind => ({
    ...kind,
    onceThereIsRoom: (sessionId, saved, aTry) =>
      Effect.suspend(() => {
        came.add(sessionId);
        return heldBefore.has(sessionId)
          ? Effect.never
          : (kind.onceThereIsRoom?.(sessionId, saved, aTry) ?? aTry);
      }).pipe(Effect.onInterrupt(() => Effect.sync(() => ended.add(sessionId)))),
  });
  const list = (owedWork: OwedWork["Service"]): OwedWork["Service"] => ({
    ...owedWork,
    add: (kind) => owedWork.add(kind.name === continuationPieces.name ? watched(kind) : kind),
  });
  return { came, ended, list };
};

/**
 * Sending after a start of the Host that found more cut Sessions than it starts at once: as many wait
 * at the gate, `waiting` is the next in the line and `last` the one behind it.
 */
const withALine = Effect.fnUntraced(function* (which: "parked" | "notYetInLine") {
  const { dataFolder, sessions } = yield* severalKilled(atOnce + 2);
  const [waiting = assert.fail("None waits."), last = assert.fail("None is last.")] =
    sessions.slice(atOnce);
  const line = watchedLine(new Set(which === "parked" ? [] : [waiting]));
  const gate = waitingAtAGate();
  const adapter = gate.going.module.harnessAdapter?.({
    environmentMark: () => ({ capturesBegun: 0 }),
    refreshEnvironment: () => Effect.void,
  });
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(run));
  yield* Effect.flatMap(TestClock.withLive(Clock.currentTimeMillis), TestClock.setTime);
  const services = yield* Layer.build(
    servicesOn(adapter ?? assert.fail("The Slot is empty."), dataFolder, { list: line.list }),
  ).pipe(Scope.provide(run));
  const sending = yield* Effect.gen(function* () {
    const [records, owedWork] = yield* Effect.all([SessionRecords, OwedWork]);
    yield* records.closeLeftOpen({
      secondSnapshots: () => Effect.void,
      sessionsToGoOn: owedWork.sessionsOwed(continuationPieces.name),
      continuation: oweContinuationOf(owedWork),
    });
    yield* owedWork.takeUp;
    return yield* Sending;
  }).pipe(Effect.provideContext(services));
  yield* until(() => gate.came() === atOnce && line.came.size === atOnce + 2);
  assert.deepStrictEqual(
    sessions.map((id) => continuationsOwed(dataFolder, id)[0]?.tries),
    [...sessions.slice(2).map(() => 1), 0, 0],
  );
  return { ...gate, dataFolder, last, line, sending, waiting };
});

const stopped = (sending: Sending["Service"], sessionId: SessionId) =>
  sending.stop({ sessionId, requestId: newRequestId() });
const deleted = (sending: Sending["Service"], sessionId: SessionId) =>
  sending.delete({ sessionId, requestId: newRequestId() });

describe("a continuation withdrawn before its start has a place", { timeout: 60_000 }, () => {
  for (const [how, withdraw] of [
    ["the user's Stop", stopped],
    ["a delete of its Session", deleted],
  ] as const) {
    it.effect(`by ${how} waits no longer, and the next in line starts in its place`, () =>
      Effect.gen(function* () {
        const { dataFolder, fixture, going, last, left, line, open, sending, waiting } =
          yield* withALine("parked");
        yield* withdraw(sending, waiting);
        yield* until(() => line.ended.has(waiting));
        const endedAtOnce = [...line.ended];
        const leftTheGate = left();
        yield* open;
        yield* until(() => going.asked.length === atOnce + 1);
        yield* TestClock.adjust("10 minutes");

        assert.deepStrictEqual([endedAtOnce, leftTheGate], [[waiting], 0]);
        assert.lengthOf(going.asked, atOnce + 1);
        assert.lengthOf(fixture.starts, atOnce + 1);
        assert.isFalse(isOwed(dataFolder, waiting));
        assert.isFalse(isOwed(dataFolder, last));
      }),
    );

    it.effect(`by ${how} holds nobody up where it was still to come to the line`, () =>
      Effect.gen(function* () {
        const { dataFolder, going, last, line, open, sending, waiting } =
          yield* withALine("notYetInLine");
        yield* withdraw(sending, waiting);
        yield* until(() => line.ended.has(waiting));
        yield* open;
        yield* until(() => going.asked.length === atOnce + 1);
        yield* until(() => !isOwed(dataFolder, last));

        assert.lengthOf(going.asked, atOnce + 1);
        assert.isFalse(isOwed(dataFolder, waiting));
      }),
    );
  }

  it.effect("by the setting switched off waits no longer, and none starts", () =>
    Effect.gen(function* () {
      const { fixture, going, last, left, line, open, sending, waiting } =
        yield* withALine("parked");
      yield* sending.changeBenchSettings({ continueCutTurns: false });
      yield* until(() => line.ended.has(waiting) && line.ended.has(last));
      yield* until(() => left() === atOnce);
      yield* sending.changeBenchSettings({ continueCutTurns: true });
      yield* open;
      yield* TestClock.adjust("10 minutes");

      assert.deepStrictEqual([going.asked, fixture.starts], [[], []]);
    }),
  );
});

import { Duration, Effect, FiberSet, Option, Schema } from "effect";

import { owedPieces } from "../owed-work.ts";
import type { OwedWork, OwedWorkKind } from "../owed-work.ts";
import { TurnId } from "../shapes.ts";
import type { SessionId, Turn } from "../shapes.ts";
import { secondIsWorthTrying } from "../snapshots.ts";
import { joinedUnlessHostStops, keepWhileRunning } from "./on-its-way.ts";
import type { SendingState } from "./state.ts";

// As long as a Turn waits for its first Snapshot (#63), which no message waits longer for here.
const waitedForAtMost = Duration.seconds(5);

const seconds = owedPieces("secondSnapshot", Schema.Struct({ turn: TurnId }));

/** Owes a Turn its second Snapshot, in the transaction that saves the Turn's end. */
export const oweSecondSnapshot = (
  owedWork: OwedWork["Service"],
  sessionId: SessionId,
  turn: TurnId,
): Effect.Effect<void> => owedWork.owe(sessionId, seconds.owes({ turn }));

/** Owes the second Snapshots of the Turns that the Host's start ended, where one is worth trying. */
export const oweSecondSnapshotsOf =
  (owedWork: OwedWork["Service"]) =>
  (sessionId: SessionId, ended: ReadonlyArray<Turn>): Effect.Effect<void> =>
    Effect.forEach(
      ended.filter(({ snapshots }) => secondIsWorthTrying(snapshots?.before)),
      ({ id }) => oweSecondSnapshot(owedWork, sessionId, id),
      { discard: true },
    );

const captureFromRecord = Effect.fnUntraced(function* (
  { projects, records, snapshots }: SendingState,
  sessionId: SessionId,
  turnId: TurnId,
) {
  const found = yield* projects.session(sessionId);
  const kept = Option.getOrUndefined(yield* records.turn(sessionId, turnId))?.snapshots;
  if (Option.isNone(found) || !secondIsWorthTrying(kept?.before) || kept?.after !== null) {
    return;
  }
  const { before } = kept;
  const { folder } = found.value;
  const stillThere = Effect.map(projects.session(sessionId), Option.isSome);
  const place = { folder, sessionId, turnId, side: "after" } as const;
  const captured = yield* snapshots.capture(place, stillThere);
  if (Option.isNone(captured)) {
    return;
  }
  const after = captured.value;
  const changes =
    after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
      ? Option.getOrNull(yield* snapshots.changesBetween(folder, before, after))
      : null;
  yield* records.saveSecondSnapshot(sessionId, turnId, after, changes);
});

const captureBeside = (state: SendingState, sessionId: SessionId, turn: TurnId) =>
  Effect.tap(FiberSet.run(state.running, captureFromRecord(state, sessionId, turn)), (fiber) =>
    Effect.sync(() => keepWhileRunning(state.secondSnapshots, turn, fiber)),
  );

/**
 * Captures the second Snapshot of a Turn whose end was just saved, beside its stream. Run under the
 * permit of `taking`, before the list comes to the piece, which then waits for this capture.
 */
export const captureSecond = (state: SendingState, sessionId: SessionId, turn: TurnId) =>
  Effect.tap(captureBeside(state, sessionId, turn), () => state.owedWork.wake(sessionId));

/**
 * A Turn's second Snapshot: the capture on its way, else, as after a crash, one begun here. One that
 * takes longer than the next message waits for it goes to the list's end.
 */
export const takingSecondSnapshots = (state: SendingState): OwedWorkKind =>
  seconds.kind({
    atHostStart: "takenUpAgain",
    carryOut: Effect.fnUntraced(function* (sessionId, piece) {
      const { turn } = piece;
      const capturing = yield* state.taking.withPermit(
        Effect.suspend(() => {
          const onItsWay = state.secondSnapshots.get(turn);
          return onItsWay === undefined
            ? captureBeside(state, sessionId, turn)
            : Effect.succeed(onItsWay);
        }),
      );
      const captured = yield* Effect.timeoutOption(
        joinedUnlessHostStops(state, capturing),
        waitedForAtMost,
      );
      if (Option.isNone(captured)) {
        yield* state.records.inOneStep(state.owedWork.oweAnew(sessionId, seconds.owes(piece)));
      }
    }),
  });

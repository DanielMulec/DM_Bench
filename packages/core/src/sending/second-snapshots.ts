import { Cause, Data, Deferred, Effect, FiberSet, Option, Predicate, Schema } from "effect";

import { owedPieces } from "../owed-work.ts";
import type { OwedWork, OwedWorkKind } from "../owed-work.ts";
import { NoSnapshot, TurnId } from "../shapes.ts";
import type { SessionId, SnapshotOutcome, SnapshotTaken, Turn } from "../shapes.ts";
import { secondIsWorthTrying } from "../snapshots.ts";
import { joinedUnlessHostStops } from "./on-its-way.ts";
import type { SendingState } from "./state.ts";

const secondSnapshotPieces = owedPieces("secondSnapshot", Schema.Struct({ turn: TurnId }));

class ChangesNotListed extends Data.TaggedError("ChangesNotListed")<{
  readonly after: SnapshotTaken;
  readonly cause: unknown;
}> {}

/** Owes a Turn its second Snapshot, in the transaction that saves the Turn's end. */
export const oweSecondSnapshot = (
  { owedWork, secondSnapshots }: Pick<SendingState, "owedWork" | "secondSnapshots">,
  sessionId: SessionId,
  turn: TurnId,
): Effect.Effect<void> =>
  Effect.andThen(
    owedWork.owe(sessionId, secondSnapshotPieces.owes({ turn })),
    Effect.sync(() => {
      secondSnapshots.set(sessionId, { turn, settled: Deferred.makeUnsafe() });
    }),
  );

/** Owes the second Snapshots of the Turns that the Host's start ended, where one is worth trying. */
export const oweSecondSnapshotsOf =
  (owedWork: OwedWork["Service"]) =>
  (sessionId: SessionId, ended: ReadonlyArray<Turn>): Effect.Effect<void> =>
    Effect.forEach(
      ended.filter(({ snapshots }) => secondIsWorthTrying(snapshots?.before)),
      ({ id }) => owedWork.owe(sessionId, secondSnapshotPieces.owes({ turn: id })),
      { discard: true },
    );

/** Done once no second Snapshot is owed any more of a Turn that ended in this run of the Host. */
export const afterTheSecondSnapshot = (
  { secondSnapshots }: SendingState,
  sessionId: SessionId,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const newest = secondSnapshots.get(sessionId);
    return newest === undefined ? Effect.void : Deferred.await(newest.settled);
  });

const settled = ({ secondSnapshots }: SendingState, sessionId: SessionId, turn: TurnId) =>
  Effect.sync(() => {
    const newest = secondSnapshots.get(sessionId);
    if (newest?.turn === turn) {
      secondSnapshots.delete(sessionId);
      Deferred.doneUnsafe(newest.settled, Effect.void);
    }
  });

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
  const captured = yield* snapshots.captureSecond({ folder, sessionId, turnId }, stillThere);
  if (Option.isNone(captured)) {
    return;
  }
  const after = captured.value;
  const changes =
    after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
      ? yield* snapshots
          .changesBetween(folder, before, after)
          .pipe(Effect.mapError((cause) => new ChangesNotListed({ after, cause })))
      : null;
  yield* records.saveSecondSnapshot(sessionId, turnId, after, changes);
});

const isChangesNotListed = (failure: unknown): failure is ChangesNotListed =>
  Predicate.isTagged(failure, "ChangesNotListed");

const outcomeAfter = (lastFailure: Cause.Cause<unknown> | null): SnapshotOutcome => {
  const failure =
    lastFailure === null ? undefined : Option.getOrUndefined(Cause.findErrorOption(lastFailure));
  return isChangesNotListed(failure) ? failure.after : new NoSnapshot({ reason: "failed" });
};

/**
 * A Turn's second Snapshot with the list of its changes, which this list alone starts. It is captured
 * among the Host's running work, so that a delete leaves Git to end what it began; the refs that a
 * deleted Session left are removed after it (`Snapshots`).
 */
export const takingSecondSnapshots = (state: SendingState): OwedWorkKind =>
  secondSnapshotPieces.kind({
    atHostStart: "takenUpAgain",
    carryOut: (sessionId, { turn }) =>
      Effect.suspend(() =>
        state.hostStops
          ? Effect.never
          : FiberSet.run(state.running, captureFromRecord(state, sessionId, turn)),
      ).pipe(
        Effect.flatMap((capturing) => joinedUnlessHostStops(state, capturing)),
        Effect.andThen(settled(state, sessionId, turn)),
      ),
    onGivenUp: (sessionId, { turn }, lastFailure) =>
      Effect.andThen(
        state.records.saveSecondSnapshot(sessionId, turn, outcomeAfter(lastFailure), null),
        settled(state, sessionId, turn),
      ),
  });

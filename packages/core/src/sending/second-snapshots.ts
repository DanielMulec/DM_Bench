import { Deferred, Effect, FiberSet, Option, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { NoSnapshot, SnapshotTaken, TurnId } from "../shapes.ts";
import type { SessionId, SnapshotOutcome, Turn } from "../shapes.ts";
import { secondIsWorthTrying } from "../snapshots.ts";
import type { PlaceOfTurn } from "../snapshots/capture.ts";
import { joinedUnlessHostStops } from "./on-its-way.ts";
import type { SendingState } from "./state.ts";

const SecondSnapshot = Schema.Struct({
  turn: TurnId,
  captured: Schema.NullOr(SnapshotTaken).annotate({
    description:
      "The Snapshot once it is taken: its list of changes is then all that is left to make.",
  }),
});
type SecondSnapshotOwed = typeof SecondSnapshot.Type;
const secondSnapshotPieces = owedPieces("secondSnapshot", SecondSnapshot);
const standingSnapshotPieces = owedPieces("standingSnapshot", Schema.Struct({ turn: TurnId }));

const owes = (turn: TurnId, captured: SnapshotTaken | null = null) =>
  secondSnapshotPieces.owes({ turn, captured });

/** Owes a Turn its second Snapshot, in the transaction that saves the Turn's end. */
export const oweSecondSnapshot = (
  { owedWork, secondSnapshots }: Pick<SendingState, "owedWork" | "secondSnapshots">,
  sessionId: SessionId,
  turn: TurnId,
): Effect.Effect<void> =>
  Effect.andThen(
    owedWork.owe(sessionId, owes(turn)),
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
      ({ id }) => owedWork.owe(sessionId, owes(id)),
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

const takenBefore = (
  { snapshots }: SendingState,
  place: PlaceOfTurn,
  { captured }: SecondSnapshotOwed,
) =>
  captured === null
    ? Effect.catchIf(
        snapshots.secondStanding(place),
        ({ missing }) => missing,
        () => Effect.succeedNone,
      )
    : Effect.succeedSome(captured);

const captureFromRecord = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  piece: SecondSnapshotOwed,
) {
  const { owedWork, projects, records, snapshots } = state;
  const turnId = piece.turn;
  const found = yield* projects.session(sessionId);
  const kept = Option.getOrUndefined(yield* records.turn(sessionId, turnId))?.snapshots;
  if (Option.isNone(found) || !secondIsWorthTrying(kept?.before) || kept?.after !== null) {
    return;
  }
  const { before } = kept;
  const { folder } = found.value;
  const place = { folder, sessionId, turnId };
  const stillThere = Effect.map(projects.session(sessionId), Option.isSome);
  const keepCaptured = (captured: SnapshotTaken) =>
    owedWork.replace(sessionId, secondSnapshotPieces.owes(piece), owes(turnId, captured));
  const taken = yield* takenBefore(state, place, piece);
  if (piece.captured === null && Option.isSome(taken)) {
    yield* keepCaptured(taken.value);
  }
  const captured: Option.Option<SnapshotOutcome> = Option.isSome(taken)
    ? taken
    : yield* snapshots.captureSecond(place, stillThere, keepCaptured);
  if (Option.isNone(captured)) {
    return;
  }
  const after = captured.value;
  const changes =
    after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
      ? yield* snapshots.changesBetween(folder, before, after)
      : null;
  yield* records.saveSecondSnapshot(sessionId, turnId, after, changes);
});

const saveWithoutChanges = (
  state: SendingState,
  sessionId: SessionId,
  turn: TurnId,
  taken: SnapshotTaken | null,
) =>
  Effect.andThen(
    state.records.saveSecondSnapshot(
      sessionId,
      turn,
      taken ?? new NoSnapshot({ reason: "failed" }),
      null,
    ),
    settled(state, sessionId, turn),
  );

const turnIsShown = ({ records }: SendingState, sessionId: SessionId, turn: TurnId) =>
  Effect.map(records.turn(sessionId, turn), Option.isSome);

/**
 * A Turn's second Snapshot with the list of its changes, which this list alone starts. It is captured
 * among the Host's running work, so that a delete leaves Git to end what it began; the refs that a
 * deleted Session left are removed after it (`Snapshots`).
 */
export const takingSecondSnapshots = (state: SendingState): OwedWorkKind =>
  secondSnapshotPieces.kind({
    atHostStart: "takenUpAgain",
    carryOut: (sessionId, piece) =>
      Effect.suspend(() =>
        state.hostStops
          ? Effect.never
          : FiberSet.run(state.running, captureFromRecord(state, sessionId, piece)),
      ).pipe(
        Effect.flatMap((capturing) => joinedUnlessHostStops(state, capturing)),
        Effect.andThen(settled(state, sessionId, piece.turn)),
      ),
    onGivenUp: (sessionId, { captured, turn }) =>
      captured === null
        ? Effect.map(turnIsShown(state, sessionId, turn), (shown) =>
            shown ? standingSnapshotPieces.owes({ turn }) : undefined,
          )
        : saveWithoutChanges(state, sessionId, turn, captured),
  });

/**
 * Looking whether Git holds the second Snapshot of a Turn whose capture was given up, as a crash right
 * after Git wrote it leaves it. It captures and compares nothing.
 */
export const lookingForSecondSnapshots = (state: SendingState): OwedWorkKind =>
  standingSnapshotPieces.kind({
    atHostStart: "takenUpAgain",
    carryOut: Effect.fnUntraced(function* (sessionId, { turn }) {
      const found = yield* state.projects.session(sessionId);
      if (Option.isSome(found) && (yield* turnIsShown(state, sessionId, turn))) {
        const { folder } = found.value;
        const standing = yield* state.snapshots.secondStanding({ folder, sessionId, turnId: turn });
        yield* saveWithoutChanges(state, sessionId, turn, Option.getOrNull(standing));
      }
    }),
    onGivenUp: (sessionId, { turn }) => saveWithoutChanges(state, sessionId, turn, null),
  });

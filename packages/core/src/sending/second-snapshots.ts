import { Deferred, Effect, FiberSet, Option, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { NoSnapshot, SnapshotTaken, TurnId } from "../shapes.ts";
import type { SessionId, SnapshotOutcome, Turn, TurnSnapshots } from "../shapes.ts";
import { secondIsWorthTrying } from "../snapshots.ts";
import type { PlaceOfTurn } from "../snapshots/capture.ts";
import { joinedUnlessHostStops } from "./on-its-way.ts";
import type { SendingState } from "./state.ts";
import type { StreamTurn } from "./stream-state.ts";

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

export const oweSecondSnapshot = (
  { owedWork }: Pick<SendingState, "owedWork">,
  sessionId: SessionId,
  turn: TurnId,
): Effect.Effect<void> => owedWork.owe(sessionId, owes(turn));

export const oweSecondSnapshotsOf =
  (owedWork: OwedWork["Service"]) =>
  (sessionId: SessionId, ended: ReadonlyArray<Turn>): Effect.Effect<void> =>
    Effect.forEach(
      ended.filter(({ snapshots }) => secondIsWorthTrying(snapshots?.before)),
      ({ id }) => owedWork.owe(sessionId, owes(id)),
      { discard: true },
    );

const onceSettled = ({ owedWork }: SendingState, sessionId: SessionId) =>
  Effect.forEach(
    [secondSnapshotPieces, standingSnapshotPieces],
    ({ name }) => owedWork.onceNoneOf(sessionId, name, Effect.void),
    { discard: true },
  );

const isAwaited = (snapshots: TurnSnapshots | undefined) =>
  snapshots?.after === null && secondIsWorthTrying(snapshots.before);

// T3 Code starts no turn while the capture after the one before is still owed, however long that
// takes, and its limit of 5 seconds is that of a capture before a turn alone (#121).
export const capturingBefore = (state: SendingState, sessionId: SessionId, folder: string) =>
  Effect.fnUntraced(function* (
    { started, stopAsked }: StreamTurn,
    reportsOver: Effect.Effect<void> = Effect.never,
  ) {
    const cancelled = Effect.raceFirst(Deferred.await(stopAsked), reportsOver);
    const ofTheTurnBefore = Effect.map(
      state.records.snapshotsOfTurnBefore(sessionId, started.id, folder),
      Option.getOrUndefined,
    );
    let earlier = yield* ofTheTurnBefore;
    if (isAwaited(earlier)) {
      const goesOn = yield* Effect.raceFirst(
        Effect.as(onceSettled(state, sessionId), true),
        Effect.as(cancelled, false),
      );
      if (!goesOn) {
        return;
      }
      earlier = yield* ofTheTurnBefore;
    }
    const after = earlier?.after ?? null;
    const known =
      after?._tag === "SnapshotTaken"
        ? yield* Effect.raceFirst(
            state.snapshots.earlierHeld({ folder, sessionId, turnId: started.id }, after),
            Effect.as(cancelled, "cancelled" as const),
          )
        : null;
    if (known !== "cancelled") {
      yield* started.captureBefore(known);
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
  // Adopt an existing .../after ref instead of overwriting it: a crash may have written the ref
  // before saving `captured`, or the Working Folder may be gone since (ADR 0024).
  const taken = yield* takenBefore(state, place, piece);
  if (piece.captured === null && Option.isSome(taken)) {
    yield* keepCaptured(taken.value);
  }
  const captured: Option.Option<SnapshotOutcome> = Option.isSome(taken)
    ? taken
    : yield* snapshots.captureSecond(place, before, stillThere, keepCaptured);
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
  Effect.asVoid(
    state.records.saveSecondSnapshot(
      sessionId,
      turn,
      taken ?? new NoSnapshot({ reason: "failed" }),
      null,
    ),
  );

const turnIsShown = ({ records }: SendingState, sessionId: SessionId, turn: TurnId) =>
  Effect.map(records.turn(sessionId, turn), Option.isSome);

export const takingSecondSnapshots = (state: SendingState): OwedWorkKind =>
  secondSnapshotPieces.kind({
    atHostStart: "takenUpAgain",
    carryOut: (sessionId, piece) =>
      Effect.suspend(() =>
        state.hostStops
          ? Effect.never
          : FiberSet.run(state.running, captureFromRecord(state, sessionId, piece)),
      ).pipe(Effect.flatMap((capturing) => joinedUnlessHostStops(state, capturing))),
    onGivenUp: (sessionId, { captured, turn }) =>
      captured === null
        ? Effect.map(turnIsShown(state, sessionId, turn), (shown) =>
            shown ? standingSnapshotPieces.owes({ turn }) : undefined,
          )
        : saveWithoutChanges(state, sessionId, turn, captured),
  });

// Before marking a missing capture failed, run a 5-try ref lookup so an already-written ref
// is adopted rather than silently discarded (ADR 0024).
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

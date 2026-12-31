import { Clock, Data, DateTime, Deferred, Duration, Effect, Option } from "effect";

import type { OwedPiece, OwedWorkKind } from "../owed-work/kinds.ts";
import type { SessionId, Turn, TurnId } from "../shapes.ts";
import { failedUnexplained } from "../turn-endings.ts";
import {
  continuationPieces,
  laterWaits,
  messageOf,
  unsavedSnapshotPieces,
} from "./continuation-pieces.ts";
import type { Continuation } from "./continuation-pieces.ts";
import type { FirstMessage, TryOutcome } from "./owed-message.ts";
import { settingsForTurn } from "./settings-change.ts";
import { conversationToResume, startContinuation } from "./starting.ts";
import type { BegunTry } from "./starting.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";
import { isUnhandedContinuation } from "./stream-state.ts";
import type { OpenStream } from "./stream-state.ts";
import { endUnhandedContinuation } from "./withdrawing.ts";

const placeOfASilentStartIsKeptFor = Duration.seconds(30);

class NoHarnessReadIt extends Data.TaggedError("NoHarnessReadIt")<{ readonly message: string }> {}

type Begun = BegunTry | "notWanted" | "hostStops";

const startUnlessNotWanted = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
  isLastTry: boolean,
): Effect.fn.Return<Begun> {
  const here = Option.getOrUndefined(yield* sessionHere(state, sessionId));
  const harness = Option.getOrUndefined(state.slot);
  if (
    here === undefined ||
    harness === undefined ||
    !(yield* state.records.stillToContinue(sessionId, piece.cut))
  ) {
    return "notWanted";
  }
  const conversation = yield* conversationToResume(state, sessionId, harness.id);
  if (conversation.conversationId === null) {
    return "notWanted";
  }
  const setTo = (yield* Effect.orDie(settingsForTurn(state, sessionId))).settings;
  return yield* startContinuation(state, {
    sessionId,
    harness,
    folder: here.folder,
    setTo,
    conversation,
    cut: piece.cut,
    text: messageOf(piece),
    isLastTry,
    keep: (turn) =>
      Effect.andThen(
        state.owedWork.replace(
          sessionId,
          continuationPieces.owes(piece),
          continuationPieces.owes({ ...piece, turn }),
        ),
        piece.turn === null
          ? Effect.void
          : state.owedWork.owe(sessionId, unsavedSnapshotPieces.owes({ turn: piece.turn })),
      ),
  });
});

const goOnWithTheTurn = Effect.fnUntraced(function* (
  { turn }: OpenStream,
  first: FirstMessage,
  isLastTry: boolean,
) {
  const outcome = Deferred.makeUnsafe<TryOutcome>();
  turn.first = {
    ...first,
    origin: { _tag: "Continuation", outcome },
    mayPrepareAnotherStream: !isLastTry,
  };
  yield* Deferred.succeed(first.owed.answered, undefined);
  return {
    turn: turn.started.id,
    handOverSettled: first.owed.left,
    outcome,
  } satisfies BegunTry;
});

const isStillAskedFor = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
) {
  const { continueCutTurns } = yield* state.benchSettings.current;
  return (
    continueCutTurns && (yield* state.owedWork.isNext(sessionId, continuationPieces.owes(piece)))
  );
});

const beginTry = (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
  isLastTry: boolean,
): Effect.Effect<Begun> =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* (): Effect.fn.Return<Begun> {
        if (state.hostStops) {
          return "hostStops";
        }
        if (!(yield* isStillAskedFor(state, sessionId, piece))) {
          yield* endUnhandedContinuation(state, sessionId);
          return "notWanted";
        }
        const open = state.streams.get(sessionId);
        const prepared = open !== undefined && isUnhandedContinuation(open) ? open : undefined;
        const first = prepared?.turn.first ?? null;
        return prepared === undefined || first === null
          ? yield* startUnlessNotWanted(state, sessionId, piece, isLastTry)
          : yield* goOnWithTheTurn(prepared, first, isLastTry);
      }),
    ),
  );

const leftInGitBy = (state: SendingState, sessionId: SessionId, turn: TurnId | null) =>
  turn === null
    ? Effect.undefined
    : Effect.map(
        state.records.turn(sessionId, turn),
        Option.match({
          onNone: (): OwedPiece | undefined => unsavedSnapshotPieces.owes({ turn }),
          onSome: () => undefined,
        }),
      );

const outcomeOf = (
  state: SendingState,
  sessionId: SessionId,
  { handOverSettled, outcome }: BegunTry,
) =>
  Effect.raceFirst(
    Deferred.await(outcome),
    Deferred.await(handOverSettled).pipe(
      Effect.andThen(Effect.sleep(placeOfASilentStartIsKeptFor)),
      Effect.andThen(state.startPlaces.free(sessionId)),
      Effect.andThen(Effect.never),
    ),
  );

const savedTurnOf = (state: SendingState, sessionId: SessionId, { turn }: Continuation) =>
  turn === null ? Effect.succeedNone : state.records.turn(sessionId, turn);

const whenItsTurnFailedOrNow = (saved: Turn | undefined) =>
  saved?.end && failedUnexplained(saved)
    ? Effect.succeed(DateTime.toEpochMillis(saved.end.at))
    : Clock.currentTimeMillis;

const laterTry = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
): Effect.fn.Return<OwedPiece | undefined> {
  const later = piece.later === null ? 0 : piece.later === 0 ? 1 : null;
  if (later === null) {
    yield* Effect.logWarning("No Harness could be started to go on with a cut Turn; it is left.");
    return yield* leftInGitBy(state, sessionId, piece.turn);
  }
  const saved = Option.getOrUndefined(yield* savedTurnOf(state, sessionId, piece));
  const since = yield* whenItsTurnFailedOrNow(saved);
  const next = { ...piece, later, turn: saved === undefined ? piece.turn : null } as const;
  return continuationPieces.owes(next, since + laterWaits[later]);
});

/**
 * Having the Harness go on with a Turn that DM Bench's stop cut. Only a try whose message no Harness
 * provably read is followed by another: five in one Turn, then one after each of `laterWaits` in a new
 * Turn. One that was handed over and not confirmed is the last (ADR 0025).
 */
export const continuingTurns = (state: SendingState): OwedWorkKind =>
  continuationPieces.kind({
    atHostStart: "takenUpAgain",
    besideTheRest: true,
    triesInAll: ({ later }) => (later === null ? 5 : 1),
    longestWait: Duration.millis(Math.max(...laterWaits)),
    beforeTakeUp: (due) =>
      Effect.sync(() => {
        state.startPlaces.expect(
          due.map(({ piece, sessionId }) => ({ sessionId, cutAt: piece.cutAt })),
        );
      }),
    onceThereIsRoom: (sessionId, { cutAt }, aTry) =>
      state.startPlaces.within(
        { sessionId, cutAt },
        Effect.suspend(() => (state.hostStops ? Effect.never : aTry)),
      ),
    carryOut: Effect.fnUntraced(function* (sessionId, piece, isLastTry) {
      const begun = yield* beginTry(state, sessionId, piece, isLastTry);
      if (begun === "hostStops") {
        return yield* Effect.never;
      }
      if (begun === "notWanted") {
        return yield* leftInGitBy(state, sessionId, piece.turn);
      }
      if ((yield* outcomeOf(state, sessionId, begun)) === "neverRead") {
        return yield* new NoHarnessReadIt({ message: "No Harness read the message to go on." });
      }
      return yield* leftInGitBy(state, sessionId, begun.turn);
    }),
    onGivenUp: (sessionId, piece) => laterTry(state, sessionId, piece),
  });

/**
 * Removing the first Snapshot of a Turn whose message was handed to no Harness, so that the Turn was never
 * saved: Git took it before. A Session whose delete is on its way still has it, as a Host that ends
 * before that is saved keeps the Session; one that is gone owes the removal of all its Snapshots.
 */
export const removingUnsavedSnapshots = (state: SendingState): OwedWorkKind =>
  unsavedSnapshotPieces.kind({
    atHostStart: "takenUpAgain",
    besideTheRest: true,
    carryOut: Effect.fnUntraced(function* (sessionId, { turn }) {
      const [session, saved] = yield* state.taking.withPermit(
        Effect.all([state.projects.session(sessionId), state.records.turn(sessionId, turn)]),
      );
      if (Option.isSome(session) && Option.isNone(saved)) {
        const { folder } = session.value;
        yield* state.snapshots.removeFirst({ folder, sessionId, turnId: turn });
      }
    }),
  });

import { Clock, Data, Deferred, Effect, Option } from "effect";

import type { OwedPiece, OwedWorkKind } from "../owed-work/kinds.ts";
import type { SessionId } from "../shapes.ts";
import { continuationPieces, laterWaits, messageOf } from "./continuation-pieces.ts";
import type { Continuation } from "./continuation-pieces.ts";
import type { TryOutcome } from "./owed-message.ts";
import { settingsForTurn } from "./settings-change.ts";
import { conversationToResume, startContinuation } from "./starting.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";
import { isUnhandedContinuation } from "./stream-state.ts";

class NoHarnessReadIt extends Data.TaggedError("NoHarnessReadIt")<{ readonly message: string }> {}

type BegunTry = Deferred.Deferred<TryOutcome> | "notWanted" | "hostStops";

const startUnlessNotWanted = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
  isLastTry: boolean,
): Effect.fn.Return<BegunTry> {
  const here = Option.getOrUndefined(yield* sessionHere(state, sessionId));
  const harness = Option.getOrUndefined(state.slot);
  const { continueCutTurns } = yield* state.benchSettings.current;
  if (
    here === undefined ||
    harness === undefined ||
    !continueCutTurns ||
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
  });
});

const beginTry = (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
  isLastTry: boolean,
) =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.suspend((): Effect.Effect<BegunTry> => {
        if (state.hostStops) {
          return Effect.succeed("hostStops");
        }
        const stream = state.streams.get(sessionId);
        const first = stream?.turn.first ?? null;
        if (stream === undefined || first === null || !isUnhandedContinuation(stream)) {
          return startUnlessNotWanted(state, sessionId, piece, isLastTry);
        }
        const outcome = Deferred.makeUnsafe<TryOutcome>();
        stream.turn.first = { ...first, moved: isLastTry, outcome };
        return Effect.as(Deferred.succeed(first.owed.answered, undefined), outcome);
      }),
    ),
  );

const tryOnce = (
  state: SendingState,
  sessionId: SessionId,
  piece: Continuation,
  isLastTry: boolean,
): Effect.Effect<TryOutcome> =>
  state.startPlaces.within(
    { sessionId, cutAt: piece.cutAt },
    Effect.flatMap(beginTry(state, sessionId, piece, isLastTry), (begun) => {
      switch (begun) {
        case "hostStops":
          return Effect.never;
        case "notWanted":
          return Effect.succeed("over");
        default:
          return Deferred.await(begun);
      }
    }),
  );

const laterTry = Effect.fnUntraced(function* (
  piece: Continuation,
): Effect.fn.Return<OwedPiece | undefined> {
  const wait = piece.later === null ? 0 : piece.later.wait === 0 ? 1 : null;
  if (wait === null) {
    yield* Effect.logWarning("No Harness could be started to go on with a cut Turn; it is left.");
    return undefined;
  }
  const until = (yield* Clock.currentTimeMillis) + laterWaits[wait];
  return continuationPieces.owes({ ...piece, later: { wait, until } });
});

const waitUntil = ({ until, wait }: NonNullable<Continuation["later"]>) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sleep(Math.min(Math.max(0, until - now), laterWaits[wait])),
  );

/**
 * Having the Harness go on with a Turn that DM Bench's stop cut. A piece keeps its place on the list
 * until the Harness has DM Bench's message, which goes to no Harness a second time (ADR 0025). Five tries
 * that no Harness read are the list's own; one more follows after each of `laterWaits`, in a new Turn.
 */
export const continuingTurns = (state: SendingState): OwedWorkKind =>
  continuationPieces.kind({
    atHostStart: "takenUpAgain",
    besideTheRest: true,
    beforeTakeUp: (owed) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const due = owed.filter(({ piece }) => (piece.later?.until ?? 0) <= now);
        state.startPlaces.expect(
          due.map(({ piece, sessionId }) => ({ sessionId, cutAt: piece.cutAt })),
        );
      }),
    carryOut: Effect.fnUntraced(function* (sessionId, piece, isLastTry) {
      if (piece.later !== null) {
        yield* waitUntil(piece.later);
      }
      const outcome = yield* tryOnce(state, sessionId, piece, piece.later !== null || isLastTry);
      if (outcome === "over") {
        return undefined;
      }
      return piece.later === null
        ? yield* new NoHarnessReadIt({ message: "No Harness read the message to go on." })
        : yield* laterTry(piece);
    }),
    onGivenUp: (sessionId, piece) =>
      Effect.andThen(state.startPlaces.expectNoMore(sessionId), laterTry(piece)),
  });

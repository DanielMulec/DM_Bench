import { Deferred, Effect, Option, Queue, Stream } from "effect";

import type { StreamInput } from "../harness-contract.ts";
import { leaveTheList } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { StreamState, StreamTurn } from "./stream-state.ts";

/**
 * Hands a message of the Turn to the Harness Adapter by `receives`, once the list of owed work lets
 * it go; none where its Turn is stopped or over by then.
 */
type HandsOver = <A>(
  turn: StreamTurn,
  owed: OwedMessage,
  receives: Effect.Effect<A>,
) => Effect.Effect<Option.Option<A>>;

// Orca saves its stamp before the hand-over begins, so a crash between them leaves a message
// possibly handed over, never one wrongly held for unsent (ADR 0025). Both apps decline a message
// for a turn that has ended or is being stopped (#101).
/**
 * The hand-overs of the stream. The check that the Turn still wants the message, its first mark and
 * `receives` are one step under the permit of `taking`, which `whileTaking` holds, as a stop is.
 */
export const handingOverOn =
  (stream: StreamState, whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>): HandsOver =>
  (turn, owed, receives) =>
    Effect.andThen(
      Effect.interruptible(
        Effect.raceFirst(Deferred.await(owed.go), Deferred.await(turn.stopAsked)),
      ),
      whileTaking(
        Effect.suspend(() =>
          turn.stopping ? Effect.succeed(false) : turn.started.handing(owed.message.id),
        ).pipe(
          Effect.tap((goes) =>
            Effect.sync(() => {
              if (goes) {
                stream.unsettled.set(owed.message.id, turn);
              }
            }),
          ),
          Effect.flatMap((goes) => (goes ? Effect.asSome(receives) : Effect.succeedNone)),
        ),
      ),
    );

/** What the stream does with a message that its Harness Adapter does not get. */
interface Declined {
  /** The message that was to start the Turn, which was stopped before. */
  readonly start: (turn: StreamTurn) => Effect.Effect<void>;
  /** A message sent into the Turn, which is stopped or over. */
  readonly sentInto: (turn: StreamTurn, owed: OwedMessage) => Effect.Effect<void>;
}

/**
 * What the stream's Harness Adapter takes, in the order it was handed to the stream, the first
 * Snapshot of a Turn captured after `afterTheLast` before the message that starts it. The list of
 * owed work goes on past a message once the adapter asks for the next input, and so has it.
 */
export const inputsHandedOver = (
  stream: StreamState,
  handsOver: HandsOver,
  declined: Declined,
  afterTheLast: Effect.Effect<void>,
): Stream.Stream<StreamInput> => {
  let goingOut: OwedMessage | null = null;
  const adapterHasIt = Effect.sync(() => {
    if (goingOut !== null) {
      leaveTheList([goingOut]);
      goingOut = null;
    }
  });
  // The stop queued behind is of a Turn the Harness Adapter knows nothing of (#101).
  const noMoreInputs = Effect.interruptible(Effect.never);
  const goes = (turn: StreamTurn, owed: OwedMessage) =>
    Effect.map(
      handsOver(
        turn,
        owed,
        Effect.sync(() => {
          goingOut = owed;
        }),
      ),
      Option.isSome,
    );
  const starts = Effect.fnUntraced(function* (turn: StreamTurn, first: OwedMessage) {
    yield* turn.started.captureBefore(afterTheLast);
    if (yield* goes(turn, first)) {
      return true;
    }
    if (turn.stopping) {
      yield* declined.start(turn);
      return yield* noMoreInputs;
    }
    return false;
  });
  const goesOut = (input: StreamInput): Effect.Effect<boolean> => {
    const { turn } = stream;
    if (input._tag === "StartTurn" && turn.first !== null) {
      return starts(turn, turn.first.owed);
    }
    if (input._tag !== "SendMessage") {
      return Effect.succeed(true);
    }
    const owed = turn.sentInto.find(({ message }) => message.id === input.message.id);
    return owed === undefined
      ? Effect.succeed(false)
      : Effect.tap(goes(turn, owed), (went) =>
          went ? Effect.void : declined.sentInto(turn, owed),
        );
  };
  return Stream.fromEffectRepeat(
    Effect.interruptible(Effect.andThen(adapterHasIt, Queue.take(stream.inputs))),
  ).pipe(Stream.filterEffect(goesOut), Stream.ensuring(adapterHasIt));
};

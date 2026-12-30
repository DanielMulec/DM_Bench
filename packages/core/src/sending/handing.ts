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
          Effect.uninterruptible,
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
  let givenLast: OwedMessage | null = null;
  const adapterHasIt = Effect.sync(() => {
    if (givenLast !== null) {
      leaveTheList([givenLast]);
      givenLast = null;
    }
  });
  // The stop queued behind is of a Turn the Harness Adapter knows nothing of (#101).
  const noMoreInputs = Effect.interruptible(Effect.never);
  const give = (input: StreamInput) => Queue.offer(stream.given, input);
  const gives = (turn: StreamTurn, owed: OwedMessage, input: StreamInput) =>
    Effect.map(
      handsOver(
        turn,
        owed,
        Effect.tap(give(input), () =>
          Effect.sync(() => {
            givenLast = owed;
          }),
        ),
      ),
      Option.isSome,
    );
  const starts = Effect.fnUntraced(function* (
    turn: StreamTurn,
    first: OwedMessage,
    input: StreamInput,
  ) {
    yield* turn.started.captureBefore(afterTheLast);
    if (!(yield* gives(turn, first, input)) && turn.stopping) {
      yield* declined.start(turn);
      return yield* noMoreInputs;
    }
    return undefined;
  });
  const giveUnlessDeclined = (input: StreamInput): Effect.Effect<void> => {
    const { turn } = stream;
    if (input._tag === "StartTurn" && turn.first !== null) {
      return starts(turn, turn.first.owed, input);
    }
    if (input._tag !== "SendMessage") {
      return Effect.asVoid(give(input));
    }
    const owed = turn.sentInto.find(({ message }) => message.id === input.message.id);
    return owed === undefined
      ? Effect.void
      : Effect.flatMap(gives(turn, owed, input), (given) =>
          given ? Effect.void : declined.sentInto(turn, owed),
        );
  };
  return Stream.fromIterableEffectRepeat(
    Effect.interruptible(Effect.andThen(adapterHasIt, Queue.take(stream.inputs))).pipe(
      Effect.flatMap(giveUnlessDeclined),
      Effect.andThen(Queue.clear(stream.given)),
    ),
  ).pipe(Stream.ensuring(adapterHasIt));
};

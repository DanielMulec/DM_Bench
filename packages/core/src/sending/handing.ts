import { Deferred, Effect, Option, Queue, Stream } from "effect";

import type { StreamInput } from "../harness-contract.ts";
import { leaveTheList } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { HandedMessage, StreamState, StreamTurn } from "./stream-state.ts";

/**
 * Hands a message of the Turn to the Harness Adapter by `receives`, once the list of owed work lets
 * it go; none where its Turn is stopped or over by then, or its stream is draining.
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
          turn.stopping || stream.draining
            ? Effect.succeed(false)
            : turn.started.handing(owed.message.id),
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

/**
 * Captures the first Snapshot of a Turn once the second of the one before is settled, as `before` says.
 * A Turn that a message starts waits for that as long as the message does, and has none once it is
 * stopped meanwhile; one the Harness started waits within the first Snapshot's limit.
 */
export const capturingBefore =
  (before: Effect.Effect<void>) =>
  (turn: StreamTurn): Effect.Effect<void> => {
    const { first, started, stopAsked } = turn;
    return first === null
      ? started.captureBefore(before)
      : Effect.raceFirst(Effect.as(before, true), Effect.as(Deferred.await(stopAsked), false)).pipe(
          Effect.flatMap((goesOn) => (goesOn ? started.captureBefore(Effect.void) : Effect.void)),
        );
  };

/** What the stream does with a message that its Harness Adapter does not get. */
interface Declined {
  /** The message that was to start the Turn, which was stopped before. */
  readonly start: (turn: StreamTurn) => Effect.Effect<void>;
  /** A message sent into the Turn, which is stopped or over. */
  readonly sentInto: (turn: StreamTurn, owed: OwedMessage) => Effect.Effect<void>;
}

const notTakenYet = (stream: StreamState): Effect.Effect<ReadonlyArray<HandedMessage>> =>
  Effect.gen(function* () {
    const given = yield* Queue.clear(stream.given);
    yield* Queue.offerAll(
      stream.given,
      given.filter(({ handed }) => handed === null),
    );
    return given.flatMap(({ handed }) => {
      if (handed === null) {
        return [];
      }
      stream.unsettled.delete(handed.owed.message.id);
      return [handed];
    });
  });

/**
 * Takes the messages back that the Harness Adapter was given and has not taken, and saves each as
 * never read: at a stop, at an end of the Turn other than completed and at the stream's end. A
 * completed end held up for one stays held up. Run under the permit of `taking`.
 */
export const takeBackNotTaken = (
  stream: StreamState,
): Effect.Effect<ReadonlyArray<HandedMessage>> =>
  notTakenYet(stream).pipe(
    Effect.tap(
      Effect.forEach(({ owed, turn }) => turn.started.neverRead(owed.message.id, true), {
        discard: true,
      }),
    ),
    Effect.uninterruptible,
  );

/** What giving a stream's Harness Adapter its inputs takes of the stream's run. */
interface Giving {
  /** Runs a step under the permit of `taking`. */
  readonly whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>;
  readonly handsOver: HandsOver;
  readonly declined: Declined;
  readonly captureBefore: (turn: StreamTurn) => Effect.Effect<void>;
}

/**
 * Gives the stream's Harness Adapter its inputs, in the order they were handed to the stream, the
 * first Snapshot of a Turn captured before the message that starts it. What the stop took back
 * (`stopOnce`) is followed up as the stop comes to its place among them.
 */
export const givingTheInputs = (
  stream: StreamState,
  { captureBefore, declined, handsOver, whileTaking }: Giving,
): Effect.Effect<never> => {
  // The stop queued behind is of a Turn the Harness Adapter knows nothing of (#101).
  const noMoreInputs = Effect.never;
  const give = (input: StreamInput, handed: HandedMessage | null) =>
    Queue.offer(stream.given, { input, handed });
  const giveNoMessage = (input: StreamInput) => Effect.asVoid(whileTaking(give(input, null)));
  const gives = (turn: StreamTurn, owed: OwedMessage, input: StreamInput) =>
    Effect.map(handsOver(turn, owed, give(input, { owed, turn })), Option.isSome);
  const starts = Effect.fnUntraced(function* (
    turn: StreamTurn,
    first: OwedMessage,
    input: StreamInput,
  ) {
    yield* captureBefore(turn);
    if (!(yield* gives(turn, first, input)) && turn.stopping) {
      yield* declined.start(turn);
      return yield* noMoreInputs;
    }
    return undefined;
  });
  const sendsInto = (turn: StreamTurn, owed: OwedMessage, input: StreamInput) =>
    Effect.flatMap(gives(turn, owed, input), (given) =>
      given || stream.draining ? Effect.void : declined.sentInto(turn, owed),
    );
  const stops = Effect.fnUntraced(function* (turn: StreamTurn, input: StreamInput) {
    const back = yield* whileTaking(Effect.sync(() => stream.takenBackAtTheStop));
    if (back.some(({ owed }) => owed === turn.first?.owed)) {
      yield* declined.start(turn);
      return true;
    }
    yield* Effect.forEach(back, (handed) => declined.sentInto(handed.turn, handed.owed), {
      discard: true,
    });
    yield* giveNoMessage(input);
    return false;
  }, Effect.uninterruptible);
  const giveUnlessDeclined = (input: StreamInput): Effect.Effect<void> => {
    const { turn } = stream;
    switch (input._tag) {
      case "StartTurn":
        return turn.first === null ? giveNoMessage(input) : starts(turn, turn.first.owed, input);
      case "SendMessage": {
        const owed = turn.sentInto.find(({ message }) => message.id === input.message.id);
        return owed === undefined ? Effect.void : sendsInto(turn, owed, input);
      }
      case "StopTurn":
        return Effect.flatMap(stops(turn, input), (unstarted) =>
          unstarted ? noMoreInputs : Effect.void,
        );
      default:
        return giveNoMessage(input);
    }
  };
  return Effect.forever(Effect.flatMap(Queue.take(stream.inputs), giveUnlessDeclined));
};

/**
 * The inputs given to the stream's Harness Adapter, as it takes them: one at a time, each under the
 * permit of `taking`, which `whileTaking` holds, so that a stop takes back the others. The list of
 * owed work goes on past a message once the adapter asks for the next input, and so has it.
 */
export const inputsTaken = (
  stream: StreamState,
  whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>,
): Stream.Stream<StreamInput> => {
  let takenLast: OwedMessage | null = null;
  const adapterHasIt = Effect.sync(() => {
    if (takenLast !== null) {
      leaveTheList([takenLast]);
      takenLast = null;
    }
  });
  const takeNext = Effect.map(
    Queue.poll(stream.given),
    Option.match({
      onNone: () => [],
      onSome: ({ handed, input }) => {
        takenLast = handed?.owed ?? null;
        return [input];
      },
    }),
  );
  return Stream.fromIterableEffectRepeat(
    Effect.andThen(
      Effect.interruptible(Effect.andThen(adapterHasIt, Queue.peek(stream.given))),
      whileTaking(takeNext),
    ),
  ).pipe(Stream.ensuring(adapterHasIt));
};

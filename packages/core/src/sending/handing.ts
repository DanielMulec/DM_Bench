import { Deferred, Effect, Queue, Stream } from "effect";

import type { StreamInput } from "../harness-contract.ts";
import { leaveTheList } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";
import { turnRuns } from "./stream-state.ts";
import type { StreamState, StreamTurn } from "./stream-state.ts";

/** Says whether a message goes to the Harness Adapter now, where `isWanted` says it still is. */
type MarkedAsHanding = (
  turn: StreamTurn,
  owed: OwedMessage,
  isWanted?: () => boolean,
) => Effect.Effect<boolean>;

// Orca saves its stamp before the hand-over begins, so a crash between them leaves a message
// possibly handed over, never one wrongly held for unsent (ADR 0025).
/**
 * Waits until the list of owed work lets a message go, saves its first mark and lets the list go
 * on. `whileTaking` runs a step under the permit of `taking`.
 */
export const markingAsHanding =
  (whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>): MarkedAsHanding =>
  (turn, owed, isWanted = () => true) =>
    Effect.andThen(
      Effect.interruptible(Deferred.await(owed.go)),
      whileTaking(
        Effect.tap(
          Effect.suspend(() =>
            isWanted() ? turn.started.handing(owed.message.id) : Effect.succeed(false),
          ),
          () => Effect.sync(() => leaveTheList([owed])),
        ),
      ),
    );

// Both apps decline a message for a turn that has ended or is being stopped (#101).
/**
 * What the stream's Harness Adapter takes, in the order it was handed to the stream: a message once
 * it is marked, the first Snapshot of the Turn it starts captured after `afterTheLast`, and none
 * that was sent into a Turn which has ended or is being stopped.
 */
export const inputsHandedOver = (
  stream: StreamState,
  markedAsHanding: MarkedAsHanding,
  afterTheLast: Effect.Effect<void>,
): Stream.Stream<StreamInput> => {
  const goesOut = (input: StreamInput): Effect.Effect<boolean> => {
    const { turn } = stream;
    if (input._tag === "StartTurn" && turn.first !== null) {
      return Effect.andThen(
        turn.started.captureBefore(afterTheLast),
        markedAsHanding(turn, turn.first.owed),
      );
    }
    if (input._tag !== "SendMessage") {
      return Effect.succeed(true);
    }
    const owed = turn.sentInto.find(({ message }) => message.id === input.message.id);
    return owed === undefined
      ? Effect.succeed(false)
      : markedAsHanding(turn, owed, () => turnRuns(stream) && !turn.stopping);
  };
  return Stream.fromEffectRepeat(Effect.interruptible(Queue.take(stream.inputs))).pipe(
    Stream.filterEffect(goesOut),
  );
};

import { Deferred, Effect, Queue } from "effect";

import { takeBackNotTaken } from "./handing.ts";
import { leaveTheList } from "./owed-message.ts";
import { messagesOf, turnRuns } from "./stream-state.ts";
import type { StreamState } from "./stream-state.ts";

const noteStop = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      stream.stoppedByUser = by === "user";
      stream.turn.started.stopBegun();
      Deferred.doneUnsafe(stream.turn.stopAsked, Effect.void);
    }
  });

/**
 * Hands the stop asked of the Turn that runs on the stream, if any, to its Harness Adapter, once. Run
 * under the permit of `taking`.
 */
export const handStop = (stream: StreamState) =>
  Effect.sync(() => {
    const { turn } = stream;
    if (turnRuns(stream) && turn.stopping && !turn.stopHanded) {
      turn.stopHanded = true;
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

const takeBackOnceStopped = (stream: StreamState) =>
  Effect.suspend(() =>
    stream.turn.stopping
      ? Effect.map(takeBackNotTaken(stream), (back) => {
          stream.takenBackAtTheStop = [...stream.takenBackAtTheStop, ...back];
          const neverToBeHanded = messagesOf(stream.turn).filter(({ message }) =>
            stream.turn.started.neverHanded(message.id),
          );
          leaveTheList(neverToBeHanded);
        })
      : Effect.void,
  );

/**
 * Asks the Turn that runs on the stream, if any, to stop, under the permit of `taking`: from then on it
 * takes no answer, nor its Harness Adapter a message it has not taken, for which the list of owed work
 * waits no more; `handStop` hands the stop on. The user's closes the open Background Tasks (#95).
 */
export const askStop = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.uninterruptible(Effect.andThen(noteStop(stream, by), takeBackOnceStopped(stream)));

/** Asks the Turn on the stream to stop for a delete and hands the stop on, in one step. */
export const stopForDelete = (stream: StreamState) =>
  Effect.andThen(askStop(stream, "deleteOrHost"), handStop(stream));

/**
 * Hands the Host's stop to the Turn on the stream, unless its end is saved already, as
 * `stopForDelete` does: it ends the Harness's work as the user's does, so that the Harness keeps in
 * its conversation that its work was stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (stream: StreamState) =>
  Effect.uninterruptible(
    Effect.andThen(
      stream.turn.started.stopForHost(
        Effect.andThen(noteStop(stream, "deleteOrHost"), handStop(stream)),
      ),
      takeBackOnceStopped(stream),
    ),
  );

/**
 * Has the stream end once no Turn runs on it, also while it is held: at once when none runs.
 * Run under the permit of `taking`.
 */
export const endStream = (stream: StreamState) =>
  Effect.sync(() => {
    if (stream.phase === "open") {
      stream.phase = "ending";
    }
    if (!turnRuns(stream)) {
      Deferred.doneUnsafe(stream.endNow, Effect.void);
    }
  });

import { Deferred, Effect, Queue } from "effect";

import { takeBackNotTaken } from "./handing.ts";
import { turnRuns } from "./stream-state.ts";
import type { StreamState } from "./stream-state.ts";

const beginStop = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      stream.stoppedByUser = by === "user";
      stream.turn.started.stopBegun();
      Deferred.doneUnsafe(stream.turn.stopAsked, Effect.void);
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

const takeBackOnceStopped = (stream: StreamState) =>
  Effect.suspend(() =>
    stream.turn.stopping
      ? Effect.map(takeBackNotTaken(stream), (back) => {
          stream.takenBackAtTheStop = [...stream.takenBackAtTheStop, ...back];
        })
      : Effect.void,
  );

/**
 * Hands a stop to the Turn that runs on the stream, if any, once, under the permit of `taking`: from
 * then on it takes no answer, and the Harness Adapter no message it has not taken. The user's
 * (`Sending.stop`) closes the stream's open Background Tasks as interrupted (#95).
 */
export const stopOnce = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.uninterruptible(Effect.andThen(beginStop(stream, by), takeBackOnceStopped(stream)));

/**
 * Hands the Host's stop to the Turn on the stream, unless its end is saved already, as `stopOnce`
 * does: it ends the Harness's work as the user's does, so that the Harness keeps in its conversation
 * that its work was stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (stream: StreamState) =>
  Effect.uninterruptible(
    Effect.andThen(
      stream.turn.started.stopForHost(beginStop(stream, "deleteOrHost")),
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

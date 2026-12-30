import { Deferred, Effect, Queue } from "effect";

import { turnRuns } from "./stream-state.ts";
import type { StreamState } from "./stream-state.ts";

/**
 * Hands a stop to the Turn that runs on the stream, once, in one step: from then on it takes no
 * answer and no message. The user's (`Sending.stop`) closes the stream's open Background Tasks as
 * interrupted (#95). When no Turn runs, it does nothing.
 */
export const stopOnce = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      stream.stoppedByUser = by === "user";
      stream.turn.started.stopBegun();
      Deferred.doneUnsafe(stream.turn.stopAsked, Effect.void);
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

/**
 * Hands the Host's stop to the Turn on the stream, unless its end is saved already: it ends the
 * Harness's work as the user's stop does, so that the Harness keeps in its conversation that
 * its work was stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (stream: StreamState) =>
  stream.turn.started.stopForHost(stopOnce(stream, "deleteOrHost"));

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

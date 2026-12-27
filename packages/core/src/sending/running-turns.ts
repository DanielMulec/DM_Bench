import { Duration, Effect, Queue } from "effect";
import type { Fiber } from "effect";

import type { TurnInput } from "../harness-contract.ts";
import type { SessionId, SessionItemId, TurnId } from "../shapes.ts";
import type { StartedTurn } from "../turns.ts";

/**
 * How long the Host waits, when it stops, for its running Turns and title calls to stop their
 * Harness, and a delete for the Session's Turn, title call and name write to end.
 */
export const stopGrace = Duration.seconds(10);

/**
 * How long the Host's stop gives its running Turns to end once it handed them its stop, out of
 * `stopGrace`: a Harness Adapter ends a stopped Turn within a limited time of its own, and the
 * rest of `stopGrace` goes to closing what is left.
 */
export const turnsStopWithin = Duration.seconds(6);

/** The last Turn of a Session, as Sending holds it while it runs. */
export interface LastTurn {
  readonly id: TurnId;
  readonly fiber: Fiber.Fiber<void>;
  readonly inputs: Queue.Queue<TurnInput>;
  /** Saves a further message open in the Turn, unless the Turn has ended or waits on a request. */
  readonly saveMessage: StartedTurn["saveMessage"];
  /** Hands the Turn the Host's stop, unless its end is saved already. */
  readonly stopForHost: StartedTurn["stopForHost"];
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Whether the user's stop was handed to the Turn, after which it takes no answer. */
  stopping: boolean;
}

/**
 * Hands the user's stop to the Turn, once, in one step: from then on it takes no answer and no
 * message.
 */
export const stopOnce = (last: LastTurn) =>
  Effect.sync(() => {
    if (!last.stopping) {
      last.stopping = true;
      Queue.offerUnsafe(last.inputs, { _tag: "StopTurn" });
    }
  });

/**
 * Hands the Host's stop to the Turn, unless its end is saved already: it ends the Harness's
 * work as the user's stop does, so that the Harness keeps in its conversation that its work was
 * stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (last: LastTurn) => last.stopForHost(stopOnce(last));

/**
 * Keeps the Session's fiber under its id from its start until it ends, unless a later fiber of
 * the Session took its place meanwhile.
 */
export const keepWhileRunning = (
  fibers: Map<SessionId, Fiber.Fiber<void>>,
  sessionId: SessionId,
  fiber: Fiber.Fiber<void>,
) => {
  fibers.set(sessionId, fiber);
  fiber.addObserver(() => {
    if (fibers.get(sessionId) === fiber) {
      fibers.delete(sessionId);
    }
  });
};

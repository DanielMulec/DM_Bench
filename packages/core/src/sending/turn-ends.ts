import { Deferred, Effect } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import { takeBackNotTaken } from "./handing.ts";
import type { StreamSteps } from "./message-reports.ts";
import type { StreamState } from "./stream-state.ts";

type TurnEnded = Extract<HarnessReport, { readonly _tag: "TurnEnded" }>;

export const stoppedBeforeTheHarness: TurnEnded = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
  usage: null,
};

// Neither app restarts a stream that goes on because the Harness dropped a message, and a new stream
// would meet a stop reason again, such as a Harness that is missing (#101). Each try of a continuation
// takes a new stream (#108).
const newStreamTakesTheTurn = (stream: StreamState, end: TurnEnded): boolean => {
  const { first, retryWithdrawn, started, stopping } = stream.turn;
  return (
    end.stopReason === null &&
    first !== null &&
    (stream.endsUnread || first.origin._tag === "Continuation") &&
    first.mayPrepareAnotherStream &&
    !stopping &&
    !retryWithdrawn &&
    started.reportedNeverRead(first.owed.message.id)
  );
};

/**
 * Takes an end reported of the Turn on the stream. In place of one after which a new stream takes the
 * Turn, the stream drains: no end and no message never read then ends the Turn before the stream does,
 * so that no report behind them, of an earlier message or a Background Task, is lost.
 */
export const takingTurnEnds =
  (stream: StreamState, { passedOver, savedWithItsEnd, whileTaking }: StreamSteps) =>
  (end: TurnEnded): Effect.Effect<void> =>
    Effect.suspend(() => {
      const { turn } = stream;
      if (stream.draining) {
        return passedOver(end);
      }
      if (turn.overtook) {
        turn.overtook = false;
        return passedOver(end);
      }
      const takeBack = takeBackNotTaken(stream);
      const drains = Effect.suspend(() => {
        if (!newStreamTakesTheTurn(stream, end)) {
          return Effect.succeed(false);
        }
        stream.draining = true;
        if (!stream.endsUnread) {
          Deferred.doneUnsafe(stream.endNow, Effect.void);
        }
        return Effect.as(takeBack, true);
      });
      const taken = turn.started.take(end);
      return Effect.flatMap(whileTaking(drains), (isDraining) =>
        isDraining
          ? Effect.logInfo("The Turn's first message was never read; a new stream takes it.")
          : savedWithItsEnd(
              turn,
              end.reason === "completed" ? taken : Effect.andThen(takeBack, taken),
            ),
      );
    });

import { Effect } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import type { StreamState, StreamTurn } from "./stream-state.ts";

export type MessageReport = Extract<
  HarnessReport,
  { readonly _tag: "MessageNeverRead" | "MessageTaken" }
>;

/** The steps of a stream's run that saving what became of a message needs. */
interface StreamSteps {
  readonly whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>;
  /** Notes that the stream had work. Run under the permit of `taking`. */
  readonly stamp: Effect.Effect<void>;
  /** Runs `taken`, which can end the Turn, with what follows that end on the stream. */
  readonly savedWithItsEnd: (turn: StreamTurn, taken: Effect.Effect<void>) => Effect.Effect<void>;
  readonly passedOver: (report: HarnessReport) => Effect.Effect<void>;
}

/**
 * Saves what the Harness Adapter tells of a message into the Turn the message is of, also after that
 * Turn's end and while the next one runs, as Orca settles a send it gave up waiting for (#101).
 */
export const takingMessageReports =
  (stream: StreamState, { passedOver, savedWithItsEnd, stamp, whileTaking }: StreamSteps) =>
  (report: MessageReport): Effect.Effect<void> =>
    Effect.suspend(() => {
      const turn = stream.unsettled.get(report.id);
      if (turn === undefined) {
        return passedOver(report);
      }
      stream.unsettled.delete(report.id);
      if (report.id === turn.untakenStart) {
        turn.untakenStart = null;
        turn.overtook = false;
      }
      if (report._tag === "MessageTaken") {
        return Effect.andThen(turn.started.take(report), whileTaking(stamp));
      }
      stream.endsUnread ||= report.streamEnds;
      const noted = turn.started.neverRead(report.id, report.streamEnds);
      return turn === stream.turn ? savedWithItsEnd(turn, noted) : whileTaking(noted);
    });

// Neither app restarts a stream that goes on because the Harness dropped a message, and a new stream
// would meet a stop reason again, such as a Harness that is missing (#101).
/**
 * Whether a new stream takes the Turn over in place of the end reported, once this one has ended:
 * until then it can tell what became of earlier messages, and how its Background Tasks closed.
 */
export const movesOnAfter = (stream: StreamState, report: HarnessReport): boolean => {
  const { first, started, stopping } = stream.turn;
  return (
    report._tag === "TurnEnded" &&
    report.stopReason === null &&
    stream.endsUnread &&
    first !== null &&
    !first.moved &&
    !stopping &&
    started.reportedNeverRead(first.owed.message.id)
  );
};

import { Effect } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import { tellOutcome } from "./stream-state.ts";
import type { StreamState, StreamTurn } from "./stream-state.ts";

export type MessageReport = Extract<
  HarnessReport,
  { readonly _tag: "MessageNeverRead" | "MessageTaken" }
>;

export type SavingStartNeverRead = (
  save: (keep: Effect.Effect<void>) => Effect.Effect<void>,
) => Effect.Effect<void>;

/** The steps of a stream's run that saving what the Harness Adapter told needs. */
export interface StreamSteps {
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
  (
    stream: StreamState,
    {
      passedOver,
      savedWithItsEnd,
      stamp,
      startNeverRead,
      whileTaking,
    }: StreamSteps & { readonly startNeverRead: SavingStartNeverRead },
  ) =>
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
        return turn.started.take(report).pipe(
          Effect.andThen(whileTaking(stamp)),
          Effect.andThen(
            Effect.sync(() => {
              if (report.id === turn.first?.owed.message.id) {
                tellOutcome(turn, "over");
              }
            }),
          ),
        );
      }
      stream.endsUnread ||= report.streamEnds;
      const noted = (keep: Effect.Effect<void>) =>
        Effect.suspend(() =>
          turn.started.neverRead(report.id, report.streamEnds || stream.draining, keep),
        );
      if (turn !== stream.turn) {
        return whileTaking(noted(Effect.void));
      }
      const isItsStart = report.id === turn.first?.owed.message.id;
      return savedWithItsEnd(turn, isItsStart ? startNeverRead(noted) : noted(Effect.void));
    });

import { Effect } from "effect";

import type { BenchSettingsChange, SessionId } from "../shapes.ts";
import { endUnhandedContinuation } from "./beginning.ts";
import { continuationPieces, dropContinuation } from "./continuation-pieces.ts";
import type { SendingState } from "./state.ts";
import { isHandedContinuation } from "./stream-state.ts";

/** Follows `dropContinuation`, once that is saved. */
export const onceContinuationDropped = (state: SendingState, sessionId: SessionId) =>
  Effect.andThen(state.startPlaces.expectNoMore(sessionId), state.owedWork.wake(sessionId));

const isHanded = ({ streams }: SendingState, sessionId: SessionId): boolean => {
  const stream = streams.get(sessionId);
  return stream !== undefined && isHandedContinuation(stream);
};

const switchGoingOnOff = (state: SendingState, change: BenchSettingsChange) =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const owed = yield* state.owedWork.sessionsOwed(continuationPieces.name);
        const withdrawn = owed.filter((sessionId) => !isHanded(state, sessionId));
        const drops = Effect.forEach(
          withdrawn,
          (sessionId) => dropContinuation(state.owedWork, sessionId),
          { discard: true },
        );
        yield* state.benchSettings.change(change, drops);
        for (const sessionId of withdrawn) {
          yield* endUnhandedContinuation(state, sessionId);
          yield* onceContinuationDropped(state, sessionId);
        }
      }),
    ),
  );

/**
 * Changes DM Bench's own settings as `Sending.changeBenchSettings` promises: the switch is one step with
 * every hand-over, under the permit of `taking`, so that a continuation is handed over before it or never.
 */
export const changeBenchSettings = (state: SendingState, change: BenchSettingsChange) =>
  change.continueCutTurns === false
    ? switchGoingOnOff(state, change)
    : state.benchSettings.change(change);

import { Effect } from "effect";

import type { BenchSettingsChange, SessionId } from "../shapes.ts";
import { continuationPieces, dropContinuation } from "./continuation-pieces.ts";
import type { SendingState } from "./state.ts";
import { isHandedContinuation, isUnhandedContinuation, tellOutcome } from "./stream-state.ts";
import type { OpenStream, StreamState } from "./stream-state.ts";
import { askStop, endStream } from "./stream-stops.ts";
import { stoppedBeforeTheHarness } from "./turn-ends.ts";

/**
 * Follows `dropContinuation`, once that is saved: the wait of what was dropped ends, for its time or for a
 * place to start, and no stream is waited for.
 */
export const onceContinuationDropped = (
  { owedWork, startPlaces }: Pick<SendingState, "owedWork" | "startPlaces">,
  sessionId: SessionId,
) =>
  owedWork
    .endRemoved(sessionId)
    .pipe(
      Effect.andThen(startPlaces.expectNoMore(sessionId)),
      Effect.andThen(owedWork.wake(sessionId)),
    );

const endContinuation = Effect.fnUntraced(function* (open: OpenStream) {
  yield* askStop(open, "deleteOrHost");
  yield* open.turn.started.take(stoppedBeforeTheHarness);
  tellOutcome(open.turn, "over");
  yield* endStream(open);
});

/**
 * Ends the Session's continuation, with its stream, where no Harness has its message yet: one of the
 * user's takes its place, as in T3 Code, where a newer run drops it (#108). Run under the permit of `taking`.
 */
export const endUnhandedContinuation = ({ streams }: SendingState, sessionId: SessionId) =>
  Effect.suspend(() => {
    const open = streams.get(sessionId);
    return open !== undefined && isUnhandedContinuation(open) ? endContinuation(open) : Effect.void;
  });

/**
 * Takes a continuation off the list whose message its Harness, by what it tells now, never read, where
 * going on is switched off by then. Its Turn goes to no other stream and ends as its own one says.
 */
export const noNextTryWhileOff = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  sessionId: SessionId,
) {
  if (!isHandedContinuation(stream) || (yield* state.benchSettings.current).continueCutTurns) {
    return;
  }
  yield* state.records.inOneStep(
    dropContinuation(state.owedWork, sessionId, stream.turn.started.id),
  );
  yield* askStop(stream, "deleteOrHost");
  yield* onceContinuationDropped(state, sessionId);
});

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
        const begunLast = withdrawn.toSorted(
          (one, other) => Number(state.streams.has(one)) - Number(state.streams.has(other)),
        );
        const drops = Effect.forEach(
          withdrawn,
          (sessionId) => dropContinuation(state.owedWork, sessionId),
          { discard: true },
        );
        yield* state.benchSettings.change(change, drops);
        // One that has begun leaves its place to the next that still waits for one (#108).
        for (const sessionId of begunLast) {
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

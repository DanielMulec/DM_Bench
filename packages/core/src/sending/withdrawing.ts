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
 * Runs `save`, which saves that the Harness never read the message that started the stream's Turn. Where
 * that is a continuation's and going on is switched off by then, the same save takes the continuation off
 * the list: its Turn goes to no other stream, and runs on its own until that or a stop ends it.
 */
export const savedAsNeverRead = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  sessionId: SessionId,
  save: (keep: Effect.Effect<void>) => Effect.Effect<void>,
) {
  if (!isHandedContinuation(stream) || (yield* state.benchSettings.current).continueCutTurns) {
    return yield* save(Effect.void);
  }
  const { turn } = stream;
  yield* save(dropContinuation(state.owedWork, sessionId, turn.started.id));
  turn.retryWithdrawn = true;
  return yield* onceContinuationDropped(state, sessionId);
}, Effect.uninterruptible);

const isHanded = ({ streams }: SendingState, sessionId: SessionId): boolean => {
  const stream = streams.get(sessionId);
  return stream !== undefined && isHandedContinuation(stream);
};

const switchGoingOnOff = Effect.fnUntraced(function* (
  state: SendingState,
  change: BenchSettingsChange,
) {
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
  for (const sessionId of begunLast) {
    yield* endUnhandedContinuation(state, sessionId);
    yield* onceContinuationDropped(state, sessionId);
  }
});

/**
 * Changes DM Bench's own settings as `Sending.changeBenchSettings` promises. The switch, on or off, is one
 * step with every hand-over and every report of a message never read, under the permit of `taking`, so
 * that each of them comes wholly before it or wholly after it.
 */
export const changeBenchSettings = (state: SendingState, change: BenchSettingsChange) => {
  if (change.continueCutTurns === undefined) {
    return state.benchSettings.change(change);
  }
  return state.taking.withPermit(
    Effect.uninterruptible(
      change.continueCutTurns
        ? state.benchSettings.change(change)
        : switchGoingOnOff(state, change),
    ),
  );
};

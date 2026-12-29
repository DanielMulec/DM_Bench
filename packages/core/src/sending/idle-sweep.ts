import { Cause, Clock, Duration, Effect, Option } from "effect";

import type { IdleTime } from "../shapes.ts";
import { turnRuns } from "./open-streams.ts";
import { endStream } from "./stream-stops.ts";
import type { OpenStream } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

// Orca looks every 5 minutes, reads its setting at each look and again before it ends each Harness,
// Never ending none, as #88 records (`references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep.ts:22-23`,
// `:54-55`, `:211-239`, `:272-296`, read, not run).
const idleSweepEvery = Duration.minutes(5);

const loggedUnlessInterrupted =
  <A>(message: string, otherwise: A) =>
  (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.as(Effect.logWarning(message, { reason: Cause.pretty(cause) }), otherwise);

const idleTimeOrNoneLogged = (
  idleTime: Effect.Effect<IdleTime>,
): Effect.Effect<Option.Option<IdleTime>> =>
  idleTime.pipe(
    Effect.asSome,
    Effect.catchCause(
      loggedUnlessInterrupted(
        "The idle time could not be read; this look ends no stream for being idle.",
        Option.none<IdleTime>(),
      ),
    ),
  );

const idleLongerThan = (idleTime: Option.Option<IdleTime>, idleFor: number): boolean =>
  Option.isSome(idleTime) &&
  idleTime.value !== null &&
  idleFor >= Duration.toMillis(Duration.minutes(idleTime.value));

const streamsIdleAfterCountingWork = (
  state: SendingState,
  now: number,
  idleTime: Option.Option<IdleTime>,
) =>
  Effect.gen(function* () {
    const candidates: Array<OpenStream> = [];
    for (const [sessionId, stream] of state.streams) {
      if (stream.phase !== "open") {
        continue;
      }
      if (
        turnRuns(stream) ||
        stream.held ||
        Option.isSome(yield* state.records.openRequestOf(sessionId))
      ) {
        stream.lastWork = now;
      } else if (idleLongerThan(idleTime, now - stream.lastWork)) {
        candidates.push(stream);
      }
    }
    return candidates;
  });

const sweepOnce = (state: SendingState, idleTime: Effect.Effect<IdleTime>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const candidates = yield* streamsIdleAfterCountingWork(
      state,
      now,
      yield* idleTimeOrNoneLogged(idleTime),
    );
    for (const stream of candidates) {
      const recheckedIdleTime = yield* idleTimeOrNoneLogged(idleTime);
      if (stream.phase === "open" && idleLongerThan(recheckedIdleTime, now - stream.lastWork)) {
        yield* endStream(stream);
      }
    }
  });

/**
 * Every `idleSweepEvery`, under the permit of `taking`, ends each open stream idle for the idle
 * time, read at the look and again right before each end; never, or no read, ends none.
 */
export const sweepIdleStreams = (
  state: SendingState,
  idleTime: Effect.Effect<IdleTime>,
): Effect.Effect<never> =>
  Effect.forever(
    Effect.andThen(
      Effect.sleep(idleSweepEvery),
      Effect.catchCause(
        state.taking.withPermit(sweepOnce(state, idleTime)),
        loggedUnlessInterrupted(
          "A look of the idle sweep failed; the next one comes all the same.",
          undefined,
        ),
      ),
    ),
  );

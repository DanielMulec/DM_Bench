import { Cause, Clock, Duration, Effect, Option } from "effect";

import type { IdleTime } from "../shapes.ts";
import { endStream, turnRuns } from "./open-streams.ts";
import type { OpenStream } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

// Orca looks every 5 minutes, reads its setting at each look and again before it ends a Harness,
// Never ending none, as #88 records (`references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep.ts:22-23`,
// `:54-55`, `:211-239`, `:272-296`, read, not run).
const idleSweepEvery = Duration.minutes(5);

const idleTimeOrNoneLogged = (
  idleTime: Effect.Effect<IdleTime>,
): Effect.Effect<Option.Option<IdleTime>> =>
  idleTime.pipe(
    Effect.asSome,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.as(
            Effect.logWarning(
              "The idle time could not be read; this look ends no stream for being idle.",
              { reason: Cause.pretty(cause) },
            ),
            Option.none(),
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
    const pastIt: Array<OpenStream> = [];
    for (const [sessionId, stream] of state.streams) {
      if (stream.phase !== "open") {
        continue;
      }
      if (turnRuns(stream) || stream.held || (yield* state.records.hasOpenRequest(sessionId))) {
        stream.lastWork = now;
      } else if (idleLongerThan(idleTime, now - stream.lastWork)) {
        pastIt.push(stream);
      }
    }
    return pastIt;
  });

const sweepOnce = (state: SendingState, idleTime: Effect.Effect<IdleTime>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const pastIt = yield* streamsIdleAfterCountingWork(
      state,
      now,
      yield* idleTimeOrNoneLogged(idleTime),
    );
    if (pastIt.length === 0) {
      return;
    }
    const atTheEnd = yield* idleTimeOrNoneLogged(idleTime);
    for (const stream of pastIt) {
      if (stream.phase === "open" && idleLongerThan(atTheEnd, now - stream.lastWork)) {
        yield* endStream(stream);
      }
    }
  });

const lookLogged = (look: Effect.Effect<void>) =>
  Effect.catchCause(look, (cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning("A look of the idle sweep failed; the next one comes all the same.", {
          reason: Cause.pretty(cause),
        }),
  );

/**
 * Every `idleSweepEvery`, under the permit of `taking`, ends each open stream idle for the idle
 * time, read at the look and again right before the end; never, or no read, ends none.
 */
export const sweepIdleStreams = (
  state: SendingState,
  idleTime: Effect.Effect<IdleTime>,
): Effect.Effect<never> =>
  Effect.forever(
    Effect.andThen(
      Effect.sleep(idleSweepEvery),
      lookLogged(state.taking.withPermit(sweepOnce(state, idleTime))),
    ),
  );

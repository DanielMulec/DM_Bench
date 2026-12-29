import { Clock, Duration, Effect } from "effect";

import type { IdleTime } from "../shapes.ts";
import { endStream, turnRuns } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

// Orca looks every 5 minutes and reads its setting at each look, Never ending none, as #88 records
// (`references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep.ts:22-23`,
// `:54-55`, `:272-296`, read, not run).
const idleSweepEvery = Duration.minutes(5);

const sweepOnce = (state: SendingState, idleTime: IdleTime) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [sessionId, stream] of state.streams) {
      if (stream.phase !== "open") {
        continue;
      }
      if (turnRuns(stream) || stream.held || (yield* state.records.hasOpenRequest(sessionId))) {
        stream.lastWork = now;
      } else if (
        idleTime !== null &&
        now - stream.lastWork >= Duration.toMillis(Duration.minutes(idleTime))
      ) {
        yield* endStream(stream);
      }
    }
  });

/**
 * Every `idleSweepEvery` on Effect's clock, reads the idle time, counts the idle time of each open
 * stream with work anew and ends each whose last work lies the idle time or further back; on
 * never it ends none. Runs until interrupted.
 */
export const sweepIdleStreams = (
  state: SendingState,
  idleTime: Effect.Effect<IdleTime>,
): Effect.Effect<never> =>
  Effect.forever(
    Effect.andThen(
      Effect.sleep(idleSweepEvery),
      Effect.flatMap(idleTime, (read) => state.taking.withPermit(sweepOnce(state, read))),
    ),
  );

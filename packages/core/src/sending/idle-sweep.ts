import { Clock, Duration, Effect } from "effect";

import { endStream, turnRuns } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

// Orca looks at every chat's Harness every 5 minutes and ends one without work for 30, its default
// (`references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep.ts:22-23`,
// `:276-296`, read, not run); #92 makes the 30 minutes a setting.
const idleSweepEvery = Duration.minutes(5);
const idleTime = Duration.minutes(30);

const sweepOnce = (state: SendingState) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [sessionId, stream] of state.streams) {
      if (stream.phase !== "open") {
        continue;
      }
      if (turnRuns(stream) || stream.held || (yield* state.records.hasOpenRequest(sessionId))) {
        stream.lastWork = now;
      } else if (now - stream.lastWork > Duration.toMillis(idleTime)) {
        yield* endStream(stream);
      }
    }
  });

/**
 * Every `idleSweepEvery` on Effect's clock, counts the idle time of each open stream with work anew
 * and ends each whose last work lies further back than `idleTime`, until interrupted.
 */
export const sweepIdleStreams = (state: SendingState): Effect.Effect<never> =>
  Effect.forever(
    Effect.andThen(Effect.sleep(idleSweepEvery), state.taking.withPermit(sweepOnce(state))),
  );

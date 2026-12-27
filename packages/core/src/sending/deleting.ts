import { Effect, Fiber, FiberSet, Option } from "effect";

import type { SessionId } from "../shapes.ts";
import { keepWhileRunning, stopGrace, stopOnce } from "./running-turns.ts";
import type { LastTurn } from "./running-turns.ts";
import type { SendingState } from "./state.ts";

/** What a delete waits for, of what the Session runs as it begins. */
interface RunningForSession {
  /** Its last Turn, which ends once its Harness Adapter has stopped what it ran. */
  readonly turn: LastTurn | undefined;
  /** Its title call on its way, which the delete ends. */
  readonly titleCall: Fiber.Fiber<void> | undefined;
  /** Its name write on its way, which is bounded by its own limit. */
  readonly naming: Fiber.Fiber<void> | undefined;
}

const endRunning = ({ naming, titleCall, turn }: RunningForSession): Effect.Effect<void> =>
  Effect.all(
    [
      ...(turn === undefined ? [] : [Fiber.await(turn.fiber)]),
      ...(titleCall === undefined ? [] : [Fiber.interrupt(titleCall)]),
      ...(naming === undefined ? [] : [Fiber.await(naming)]),
    ],
    { concurrency: "unbounded", discard: true },
  );

const removeOnceStopped = (
  state: SendingState,
  sessionId: SessionId,
  runningThen: RunningForSession,
) =>
  Effect.gen(function* () {
    const stopped = yield* Effect.timeoutOption(endRunning(runningThen), stopGrace);
    if (Option.isNone(stopped)) {
      yield* Effect.logWarning(
        "The deleted Session's Harness Adapter did not stop what it ran in time; the Session is removed all the same.",
      );
    }
    yield* Effect.uninterruptible(
      Effect.andThen(state.records.remove(sessionId), state.settings.gone(sessionId)),
    );
  });

const beginDelete = (state: SendingState, sessionId: SessionId) =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const onItsWay = state.deletions.get(sessionId);
        if (onItsWay !== undefined) {
          return Option.some(onItsWay);
        }
        if (Option.isNone(yield* state.projects.session(sessionId))) {
          return Option.none<Fiber.Fiber<void>>();
        }
        const turn = state.lastTurns.get(sessionId);
        if (turn !== undefined) {
          yield* stopOnce(turn);
        }
        const removal = yield* FiberSet.run(
          state.running,
          removeOnceStopped(state, sessionId, {
            turn,
            titleCall: state.titleCalls.get(sessionId),
            naming: state.namings.get(sessionId),
          }),
        );
        keepWhileRunning(state.deletions, sessionId, removal);
        return Option.some(removal);
      }),
    ),
  );

/**
 * Deletes the Session as `Sending.delete` promises. It begins under the permit of `taking`,
 * where a message is checked, so that a message before it started the Turn it stops, and one
 * after it finds the Session gone; the removal runs with the running Turns, tracked from its
 * start.
 */
export const deleteSession = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(
    beginDelete(state, sessionId),
    Option.match({ onNone: () => Effect.void, onSome: Fiber.join }),
  );

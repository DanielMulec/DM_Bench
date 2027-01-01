import { Cause, Effect, Exit, Fiber, FiberSet } from "effect";

import type { SessionId } from "../shapes.ts";
import type { SendingState } from "./state.ts";

export const keepWhileRunning = <Key, A, E>(
  fibers: Map<Key, Fiber.Fiber<A, E>>,
  key: Key,
  fiber: Fiber.Fiber<A, E>,
) => {
  fibers.set(key, fiber);
  fiber.addObserver(() => {
    if (fibers.get(key) === fiber) {
      fibers.delete(key);
    }
  });
};

const neverDoneOnceTheHostStops = (
  state: Pick<SendingState, "hostStops">,
): Effect.Effect<undefined> => (state.hostStops ? Effect.never : Effect.undefined);

export const joinedUnlessHostStops = <A, E>(
  state: Pick<SendingState, "hostStops">,
  fiber: Fiber.Fiber<A, E>,
): Effect.Effect<A | undefined, E> =>
  Effect.flatMap(Fiber.await(fiber), (ended) =>
    Exit.isFailure(ended) && Cause.hasInterruptsOnly(ended.cause)
      ? neverDoneOnceTheHostStops(state)
      : ended,
  );

export const runForThePiece = <A, E>(
  state: SendingState,
  onItsWay: Map<SessionId, Fiber.Fiber<unknown, unknown>>,
  sessionId: SessionId,
  work: Effect.Effect<A, E>,
): Effect.Effect<A | undefined, E> =>
  Effect.flatMap(
    state.taking.withPermit(
      Effect.suspend(() =>
        state.hostStops || state.deletions.has(sessionId)
          ? Effect.undefined
          : Effect.tap(FiberSet.run(state.running, work), (fiber) =>
              Effect.sync(() => keepWhileRunning(onItsWay, sessionId, fiber)),
            ),
      ),
    ),
    (fiber) =>
      fiber === undefined ? neverDoneOnceTheHostStops(state) : joinedUnlessHostStops(state, fiber),
  );

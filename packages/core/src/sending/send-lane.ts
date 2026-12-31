import { Effect, Semaphore } from "effect";

import type { ClientRequest, Receipts } from "../receipts.ts";
import type { RequestIdUsed, SessionId } from "../shapes.ts";

/**
 * Runs a step on a Session's messages after those begun before it, one at a time: a message being
 * sent, the look at the next Queued Message and an action on one. No Session waits for another's.
 */
export type SendLane = <A, E>(
  sessionId: SessionId,
  step: Effect.Effect<A, E>,
) => Effect.Effect<A, E>;

export const makeSendLane = (): SendLane => {
  const lanes = new Map<
    SessionId,
    { readonly permit: Semaphore.Semaphore; inUseOrWaitedFor: number }
  >();
  return (sessionId, step) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const lane = lanes.get(sessionId) ?? {
          permit: Semaphore.makeUnsafe(1),
          inUseOrWaitedFor: 0,
        };
        lane.inUseOrWaitedFor += 1;
        lanes.set(sessionId, lane);
        return lane;
      }),
      (lane) => lane.permit.withPermit(step),
      (lane) =>
        Effect.sync(() => {
          lane.inUseOrWaitedFor -= 1;
          if (lane.inUseOrWaitedFor === 0) {
            lanes.delete(sessionId);
          }
        }),
    );
};

/**
 * Answers a request from its Receipt, and else carries it out in steps, each a turn of its own at
 * `receipts`, its id held for it until the last is done.
 */
export const inStepsUnderItsId = <A extends string | undefined | void, E, B, E2>(
  receipts: Receipts["Service"],
  request: ClientRequest<A, E>,
  carryOut: Effect.Effect<B, E2>,
): Effect.Effect<A | B, E | E2 | RequestIdUsed> =>
  Effect.acquireUseRelease(
    receipts.once(request, (_keep, holdId) => Effect.sync(holdId)),
    (answerOrRelease): Effect.Effect<A | B, E2> =>
      typeof answerOrRelease === "function" ? carryOut : Effect.succeed(answerOrRelease),
    (answerOrRelease) =>
      Effect.sync(() => {
        if (typeof answerOrRelease === "function") {
          answerOrRelease();
        }
      }),
  );

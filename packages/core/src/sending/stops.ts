import { Effect, Queue } from "effect";

import type { ClientRequest } from "../receipts.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { allTasksStopRequest, stopRequest, taskStopRequest } from "./client-requests.ts";
import type { SessionItemRequest, SessionRequest } from "./client-requests.ts";
import { turnRuns } from "./stream-state.ts";
import { stopOnce } from "./stream-stops.ts";
import type { SendingState } from "./state.ts";

/** Stops the Session's running Turn as `Sending.stop` promises; its Receipt names that Turn. */
export const stopTurn = (state: SendingState, asked: SessionRequest) =>
  state.receipts.once(stopRequest(asked), (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          const stream = state.streams.get(asked.sessionId);
          return stream === undefined || !turnRuns(stream)
            ? keep()
            : Effect.andThen(
                keep(undefined, { turnId: stream.turn.started.id }),
                stopOnce(stream, "user"),
              );
        }),
      ),
    ),
  );

const handStops = (
  state: SendingState,
  sessionId: SessionId,
  request: ClientRequest<void, never>,
  only: SessionItemId | undefined,
) =>
  state.receipts.once(request, (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.andThen(
          keep(),
          Effect.sync(() => {
            const stream = state.deletions.has(sessionId)
              ? undefined
              : state.streams.get(sessionId);
            for (const task of stream?.tasks.keys() ?? []) {
              if (
                stream !== undefined &&
                (only ?? task) === task &&
                !stream.stopsHanded.has(task)
              ) {
                stream.stopsHanded.add(task);
                Queue.offerUnsafe(stream.inputs, { _tag: "StopTask", task });
              }
            }
          }),
        ),
      ),
    ),
  );

/** Hands the Harness the stop of one Background Task as `Sending.stopTask` promises. */
export const stopTask = (state: SendingState, asked: SessionItemRequest) =>
  handStops(state, asked.sessionId, taskStopRequest(asked), asked.itemId);

/** Hands the Harness the stop of each Background Task as `Sending.stopAllTasks` promises. */
export const stopAllTasks = (state: SendingState, asked: SessionRequest) =>
  handStops(state, asked.sessionId, allTasksStopRequest(asked), undefined);

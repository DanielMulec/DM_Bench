import { Effect, Queue } from "effect";

import type { SessionItemId } from "../shapes.ts";
import { allTasksStopRequest, stopRequest, taskStopRequest } from "./client-requests.ts";
import type { SessionItemRequest, SessionRequest } from "./client-requests.ts";
import { turnRuns } from "./stream-state.ts";
import { stopOnce } from "./stream-stops.ts";
import type { SendingState } from "./state.ts";

// Both apps hold the queue at a stop that finds no work running too, as one that comes just after
// the Turn's end: what was queued is not to start then either (#103).
/**
 * Stops the Session's running Turn, which every Client is told, and holds its queue as `Sending.stop`
 * promises; its Receipt names that Turn.
 */
export const stopTurn = (state: SendingState, asked: SessionRequest) =>
  state.receipts.once(stopRequest(asked), (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          const stream = state.streams.get(asked.sessionId);
          const stopped = stream !== undefined && turnRuns(stream) ? stream : undefined;
          const turnId = stopped?.turn.started.id;
          const named = turnId === undefined ? undefined : { turnId };
          return Effect.andThen(
            state.records
              .save(
                asked.sessionId,
                {
                  queue: [{ _tag: "Held", byWaitingForTasks: null }],
                  ...(turnId === undefined ? null : { stopping: turnId }),
                },
                { keep: keep(undefined, named) },
              )
              .pipe(Effect.orDie),
            stopped === undefined ? Effect.void : stopOnce(stopped, "user"),
          );
        }),
      ),
    ),
  );

type TaskStop =
  | { readonly of: "oneTask"; readonly asked: SessionItemRequest }
  | { readonly of: "allTasks"; readonly asked: SessionRequest };

const handStops = (state: SendingState, stop: TaskStop) => {
  const { sessionId } = stop.asked;
  const means = (task: SessionItemId) => stop.of === "allTasks" || stop.asked.itemId === task;
  return state.receipts.once(
    stop.of === "allTasks" ? allTasksStopRequest(stop.asked) : taskStopRequest(stop.asked),
    (keep) =>
      state.taking.withPermit(
        Effect.uninterruptible(
          Effect.andThen(
            keep(),
            Effect.sync(() => {
              const stream = state.deletions.has(sessionId)
                ? undefined
                : state.streams.get(sessionId);
              for (const task of stream?.tasks.keys() ?? []) {
                if (stream !== undefined && means(task) && !stream.stopsHanded.has(task)) {
                  stream.stopsHanded.add(task);
                  Queue.offerUnsafe(stream.inputs, { _tag: "StopTask", task });
                }
              }
            }),
          ),
        ),
      ),
  );
};

/** Hands the Harness the stop of one Background Task as `Sending.stopTask` promises. */
export const stopTask = (state: SendingState, asked: SessionItemRequest) =>
  handStops(state, { of: "oneTask", asked });

/** Hands the Harness the stop of each Background Task as `Sending.stopAllTasks` promises. */
export const stopAllTasks = (state: SendingState, asked: SessionRequest) =>
  handStops(state, { of: "allTasks", asked });

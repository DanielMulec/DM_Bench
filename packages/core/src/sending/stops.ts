import { Effect, Queue, Schema } from "effect";

import { owedPieces } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work.ts";
import { SessionItemId, TurnId } from "../shapes.ts";
import { allTasksStopRequest, stopRequest, taskStopRequest } from "./client-requests.ts";
import type { SessionItemRequest, SessionRequest } from "./client-requests.ts";
import { turnRuns } from "./stream-state.ts";
import { askStop, handStop } from "./stream-stops.ts";
import type { SendingState } from "./state.ts";

const turnStops = owedPieces("stopTurn", Schema.Struct({ turn: TurnId }));
const taskStops = owedPieces("stopTasks", Schema.Struct({ tasks: Schema.Array(SessionItemId) }));

// T3 Code's interrupt passes a message on its way into the running turn, and cancels a first message
// that was not handed over (#102).
/** Handing the Harness the user's stop of a Turn, past the messages that wait for the Harness. */
export const stoppingTurns = (state: SendingState): OwedWorkKind =>
  turnStops.kind({
    atHostStart: "cancelled",
    passes: [state.handingOver.name],
    carryOut: (sessionId, { turn }) =>
      state.taking.withPermit(
        Effect.suspend(() => {
          const stream = state.streams.get(sessionId);
          return stream?.turn.started.id === turn ? handStop(stream) : Effect.void;
        }),
      ),
  });

const holdsTheQueue = { _tag: "Held", byWaitingForTasks: null } as const;

// Both apps hold the queue at a stop that finds no work running too, as one that comes just after
// the Turn's end: what was queued is not to start then either (#103).
/**
 * Stops the Session's running Turn, which every Client is told, and holds its queue as `Sending.stop`
 * promises: its Receipt names that Turn, which takes no message and no answer from the save on, and
 * the Harness is handed the stop afterwards.
 */
export const stopTurn = (state: SendingState, asked: SessionRequest) =>
  state.receipts.once(stopRequest(asked), (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const { sessionId } = asked;
          const stream = state.streams.get(sessionId);
          if (stream === undefined || !turnRuns(stream)) {
            yield* state.records
              .save(sessionId, { queue: [holdsTheQueue] }, { keep: () => keep() })
              .pipe(Effect.orDie);
            return;
          }
          const { started, stopping } = stream.turn;
          const kept = keep(undefined, { turnId: started.id });
          const owes = state.owedWork.owe(sessionId, turnStops.owes({ turn: started.id }));
          yield* state.records
            .save(
              sessionId,
              { queue: [holdsTheQueue], stopping: started.id },
              { keep: () => (stopping ? kept : Effect.andThen(kept, owes)) },
            )
            .pipe(Effect.orDie);
          if (!stopping) {
            yield* askStop(stream, "user");
            yield* state.owedWork.wake(sessionId);
          }
        }),
      ),
    ),
  );

/**
 * As `stoppingTurns`, the user's stop of Background Tasks, one after another: straight to the Harness
 * Adapter, as the stream's own inputs wait behind a message it does not hand over yet.
 */
export const stoppingTasks = (state: SendingState): OwedWorkKind =>
  taskStops.kind({
    atHostStart: "cancelled",
    passes: [state.handingOver.name],
    carryOut: (sessionId, { tasks }) =>
      state.taking.withPermit(
        Effect.sync(() => {
          const stream = state.deletions.has(sessionId) ? undefined : state.streams.get(sessionId);
          for (const task of tasks) {
            if (stream?.tasks.has(task) === true) {
              Queue.offerUnsafe(stream.given, { input: { _tag: "StopTask", task }, handed: null });
            }
          }
        }),
      ),
  });

type TaskStop =
  | { readonly of: "oneTask"; readonly asked: SessionItemRequest }
  | { readonly of: "allTasks"; readonly asked: SessionRequest };

const askTaskStops = (state: SendingState, stop: TaskStop) => {
  const { sessionId } = stop.asked;
  const means = (task: SessionItemId) => stop.of === "allTasks" || stop.asked.itemId === task;
  return state.receipts.once(
    stop.of === "allTasks" ? allTasksStopRequest(stop.asked) : taskStopRequest(stop.asked),
    (keep) =>
      state.taking.withPermit(
        Effect.uninterruptible(
          Effect.gen(function* () {
            const stream = state.deletions.has(sessionId)
              ? undefined
              : state.streams.get(sessionId);
            const tasks = [...(stream?.tasks.keys() ?? [])].filter(
              (task) => means(task) && stream?.stopsAsked.has(task) !== true,
            );
            if (stream === undefined || tasks.length === 0) {
              return yield* keep();
            }
            const owes = state.owedWork.owe(sessionId, taskStops.owes({ tasks }));
            yield* state.records.inOneStep(Effect.andThen(keep(), owes));
            for (const task of tasks) {
              stream.stopsAsked.add(task);
            }
            return yield* state.owedWork.wake(sessionId);
          }),
        ),
      ),
  );
};

/** Stops one Background Task as `Sending.stopTask` promises. */
export const stopTask = (state: SendingState, asked: SessionItemRequest) =>
  askTaskStops(state, { of: "oneTask", asked });

/** Stops each Background Task as `Sending.stopAllTasks` promises. */
export const stopAllTasks = (state: SendingState, asked: SessionRequest) =>
  askTaskStops(state, { of: "allTasks", asked });

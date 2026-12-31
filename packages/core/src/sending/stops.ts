import { Effect, Queue, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { SessionItemId, TurnId } from "../shapes.ts";
import { allTasksStopRequest, stopRequest, taskStopRequest } from "./client-requests.ts";
import type { SessionItemRequest, SessionRequest } from "./client-requests.ts";
import { answersKind } from "./answers.ts";
import { dropContinuation } from "./continuation-pieces.ts";
import { questionsLeftOpen } from "./left-questions.ts";
import { onceContinuationDropped } from "./withdrawing.ts";
import { nameOnStreamKind } from "./naming.ts";
import { turnRuns } from "./stream-state.ts";
import { askStop, handStop } from "./stream-stops.ts";
import type { SendingState } from "./state.ts";

const turnStops = owedPieces("stopTurn", Schema.Struct({ turn: TurnId }));
const taskStops = owedPieces(
  "stopTasks",
  Schema.Struct({ tasks: Schema.Array(Schema.Struct({ task: SessionItemId, turn: TurnId })) }),
);

// T3 Code's interrupt passes a message on its way into the running turn, and cancels a first message
// that was not handed over (#102).
/** Handing the Harness the user's stop of a Turn, past the messages that wait for the Harness. */
export const stoppingTurns = (state: SendingState): OwedWorkKind =>
  turnStops.kind({
    atHostStart: "cancelled",
    passes: () => [state.handingOver.name],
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
 * Stops the Session's running Turn as `Sending.stop` promises, which every Client is told: its Receipt
 * names that Turn, which takes no message and no answer from the save on, and the Harness is handed the
 * stop afterwards. What is still to go on with a cut Turn goes on no more.
 */
export const stopTurn = (state: SendingState, asked: SessionRequest) =>
  state.receipts.once(stopRequest(asked), (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const { sessionId } = asked;
          const stream = state.streams.get(sessionId);
          const dropsContinuation = dropContinuation(state.owedWork, sessionId);
          const items = (yield* questionsLeftOpen(state, sessionId)).map(({ item }) => ({
            ...item,
            closing: "cancelled" as const,
          }));
          if (stream === undefined || !turnRuns(stream)) {
            const kept = Effect.andThen(keep(), dropsContinuation);
            yield* state.records
              .save(sessionId, { items, queue: [holdsTheQueue] }, { keep: () => kept })
              .pipe(Effect.orDie);
            return yield* onceContinuationDropped(state, sessionId);
          }
          const { started, stopping } = stream.turn;
          const kept = Effect.andThen(keep(undefined, { turnId: started.id }), dropsContinuation);
          const owes = state.owedWork.owe(sessionId, turnStops.owes({ turn: started.id }));
          yield* state.records
            .save(
              sessionId,
              { items, queue: [holdsTheQueue], stopping: started.id },
              { keep: () => (stopping ? kept : Effect.andThen(kept, owes)) },
            )
            .pipe(Effect.orDie);
          if (!stopping) {
            yield* askStop(stream, "user");
          }
          return yield* onceContinuationDropped(state, sessionId);
        }),
      ),
    ),
  );

/**
 * As `stoppingTurns`, the user's stop of Background Tasks, one after another, each with the Turn that
 * holds it: straight to the Harness Adapter, past the messages and the title that wait for the Harness,
 * and behind each answer given before it, which goes past them with it.
 */
export const stoppingTasks = (state: SendingState): OwedWorkKind =>
  taskStops.kind({
    atHostStart: "cancelled",
    passes: () => [state.handingOver.name, nameOnStreamKind],
    takesAlong: [answersKind],
    carryOut: (sessionId, { tasks }) =>
      state.taking.withPermit(
        Effect.sync(() => {
          const stream = state.deletions.has(sessionId) ? undefined : state.streams.get(sessionId);
          for (const { task, turn } of tasks) {
            if (stream?.tasks.get(task)?.id === turn) {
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
            const meant = [...(stream?.tasks ?? [])].flatMap(([task, holder]) =>
              means(task) ? [{ task, turn: holder.id }] : [],
            );
            const [one] = meant;
            const kept =
              stop.of === "oneTask" && one !== undefined
                ? keep(undefined, { turnId: one.turn })
                : keep();
            const tasks = meant.filter(({ task }) => stream?.stopsAsked.has(task) !== true);
            if (stream === undefined || tasks.length === 0) {
              return yield* kept;
            }
            const owes = state.owedWork.owe(sessionId, taskStops.owes({ tasks }));
            yield* state.records.inOneStep(Effect.andThen(kept, owes));
            for (const { task } of tasks) {
              stream.stopsAsked.add(task);
            }
            return yield* state.owedWork.wake(sessionId);
          }),
        ),
      ),
  );
};

export const stopTask = (state: SendingState, asked: SessionItemRequest) =>
  askTaskStops(state, { of: "oneTask", asked });

export const stopAllTasks = (state: SendingState, asked: SessionRequest) =>
  askTaskStops(state, { of: "allTasks", asked });

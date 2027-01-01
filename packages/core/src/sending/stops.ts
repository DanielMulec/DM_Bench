import { Effect, Queue, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { SessionItemId, TurnId } from "../shapes.ts";
import { stopRequest, taskStopRequest } from "./client-requests.ts";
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
const taskStops = owedPieces("stopTasks", Schema.Struct({ task: SessionItemId, turn: TurnId }));

// T3 Code's interrupt passes a message on its way into the running turn, and cancels a first message
// that was not handed over (#102).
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

export const stoppingTasks = (state: SendingState): OwedWorkKind =>
  taskStops.kind({
    atHostStart: "cancelled",
    // A task Stop also passes open-stream titles, and pulls older answers along with it so an
    // answer saved before Stop still reaches the Harness first on the single stream path (ADR 0024).
    passes: () => [state.handingOver.name, nameOnStreamKind],
    takesAlong: [answersKind],
    carryOut: (sessionId, { task, turn }) =>
      state.taking.withPermit(
        Effect.sync(() => {
          const stream = state.deletions.has(sessionId) ? undefined : state.streams.get(sessionId);
          if (stream?.tasks.get(task)?.id === turn) {
            Queue.offerUnsafe(stream.given, { input: { _tag: "StopTask", task }, handed: null });
          }
        }),
      ),
  });

export const stopTask = (state: SendingState, asked: SessionItemRequest) =>
  state.receipts.once(taskStopRequest(asked), (keep) =>
    state.taking.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const { itemId: task, sessionId } = asked;
          const stream = state.deletions.has(sessionId) ? undefined : state.streams.get(sessionId);
          const turn = stream?.tasks.get(task)?.id;
          const kept = turn === undefined ? keep() : keep(undefined, { turnId: turn });
          if (stream === undefined || turn === undefined || stream.stopsAsked.has(task)) {
            return yield* kept;
          }
          const owes = state.owedWork.owe(sessionId, taskStops.owes({ task, turn }));
          yield* state.records.inOneStep(Effect.andThen(kept, owes));
          stream.stopsAsked.add(task);
          return yield* state.owedWork.wake(sessionId);
        }),
      ),
    ),
  );

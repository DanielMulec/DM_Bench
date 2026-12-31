import { Deferred, Effect, Schema } from "effect";

import { owedWorkKind } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import { SessionItemId } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { SendingState } from "./state.ts";

const forgetUnlessOwedAnew = (
  { owedMessages }: Pick<SendingState, "owedMessages">,
  sessionId: SessionId,
  owed: OwedMessage,
) =>
  Effect.sync(() => {
    const ofSession = owedMessages.get(sessionId);
    if (ofSession?.get(owed.message.id) === owed) {
      ofSession.delete(owed.message.id);
      if (ofSession.size === 0) {
        owedMessages.delete(sessionId);
      }
    }
  });

/**
 * Handing a message to a Harness, as the start of a Turn or into a running one, by the message's
 * id: it is lost with the stream that was to take it.
 */
export const handingOver = (
  state: Pick<SendingState, "owedMessages" | "taking">,
  owedWork: OwedWork["Service"],
): SendingState["handingOver"] => {
  const kind: SendingState["handingOver"] = owedWorkKind({
    name: "handOver",
    atHostStart: "cancelled",
    piece: Schema.Struct({ message: SessionItemId }),
    carryOut: (sessionId, { message }) =>
      Effect.gen(function* () {
        // A Turn that moved to a new stream since the list was read owes its messages anew, the
        // first of them first: one let go out of that order would wait for the first for good (#101).
        // That can be while its answer is waited for, so it is looked at again as it is let go.
        const owedNext = Effect.map(owedWork.isNext(sessionId, kind.owes({ message })), (next) =>
          next ? state.owedMessages.get(sessionId)?.get(message) : undefined,
        );
        const owed = yield* state.taking.withPermit(owedNext);
        if (owed === undefined) {
          return;
        }
        yield* Effect.gen(function* () {
          yield* Effect.raceFirst(Deferred.await(owed.answered), Deferred.await(owed.left));
          const letGo = yield* state.taking.withPermit(
            Effect.flatMap(owedNext, (now) =>
              now === owed ? Deferred.succeed(owed.go, undefined) : Effect.succeed(false),
            ),
          );
          if (letGo) {
            yield* Deferred.await(owed.left);
          }
        }).pipe(Effect.ensuring(forgetUnlessOwedAnew(state, sessionId, owed)));
      }),
  });
  return kind;
};

/** Puts the hand-over of a message on the list, inside the transaction that saves the message. */
export const oweHandOver = (state: SendingState, sessionId: SessionId, message: SessionItemId) =>
  state.owedWork.owe(sessionId, state.handingOver.owes({ message }));

/**
 * Puts the hand-overs of messages on the list anew, in their order and in place of what it still
 * holds of them, inside a transaction.
 */
export const oweHandOversAnew = (
  state: SendingState,
  sessionId: SessionId,
  owed: ReadonlyArray<OwedMessage>,
) =>
  Effect.forEach(
    owed,
    ({ message }) =>
      state.owedWork.oweAnew(sessionId, state.handingOver.owes({ message: message.id })),
    { discard: true },
  );

/**
 * Has the list hand over messages just saved as owed, their stream set to them. Run under the
 * permit of `taking`.
 */
export const handOverNext = (
  state: SendingState,
  sessionId: SessionId,
  ...owed: ReadonlyArray<OwedMessage>
) =>
  Effect.andThen(
    Effect.sync(() => {
      const ofSession = state.owedMessages.get(sessionId) ?? new Map<SessionItemId, OwedMessage>();
      state.owedMessages.set(sessionId, ofSession);
      for (const each of owed) {
        ofSession.set(each.message.id, each);
      }
    }),
    state.owedWork.wake(sessionId),
  );

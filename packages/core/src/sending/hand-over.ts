import { Deferred, Effect, Schema } from "effect";

import { owedWorkKind } from "../owed-work.ts";
import { SessionItemId } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { SendingState } from "./state.ts";

/**
 * Handing a message to a Harness, as the start of a Turn or into a running one, by the message's
 * id: it is lost with the stream that was to take it.
 */
export const handingOver = (
  state: Pick<SendingState, "owedMessages" | "taking">,
): SendingState["handingOver"] =>
  owedWorkKind({
    name: "handOver",
    atHostStart: "cancelled",
    piece: Schema.Struct({ message: SessionItemId }),
    carryOut: (_sessionId, { message }) =>
      Effect.gen(function* () {
        const owed = yield* state.taking.withPermit(
          Effect.sync(() => state.owedMessages.get(message)),
        );
        if (owed === undefined) {
          return;
        }
        yield* Deferred.succeed(owed.go, undefined);
        yield* Deferred.await(owed.left);
        state.owedMessages.delete(message);
      }),
  });

/** Puts the hand-over of a message on the list, inside the transaction that saves the message. */
export const oweHandOver = (state: SendingState, sessionId: SessionId, message: SessionItemId) =>
  state.owedWork.owe(sessionId, state.handingOver.owes({ message }));

/** Has the list hand over a message just saved, its stream set to it. Run under `taking`'s permit. */
export const handOverNext = (state: SendingState, sessionId: SessionId, owed: OwedMessage) =>
  Effect.andThen(
    Effect.sync(() => state.owedMessages.set(owed.message.id, owed)),
    state.owedWork.wake(sessionId),
  );

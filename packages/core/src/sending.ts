/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id.
 */
import { Clock, Context, Effect, FiberSet, Layer, Option } from "effect";
import { randomUUID } from "node:crypto";

import { HarnessSlot } from "./harness-slot.ts";
import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import type { ItemWrite } from "./session-records.ts";
import { SendRefused, TurnId, UserMessage } from "./shapes.ts";
import type { SessionId, SessionItemId } from "./shapes.ts";
import { runTurn } from "./turns.ts";

// The Window's access is the only access until Pairing comes.
const windowAccess = "window";

// A Client makes the id of its message as a UUID, which a Harness can take as its own.
const clientMadeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
}

export class Sending extends Context.Service<
  Sending,
  { readonly send: (message: Message) => Effect.Effect<void, SendRefused> }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const records = yield* SessionRecords;
      // The running Turns, which end with the Host.
      const running = yield* FiberSet.make();

      const send = Effect.fn("Sending.send")(function* (message: Message) {
        if (!clientMadeId.test(message.itemId)) {
          return yield* new SendRefused({
            reason: "itemIdInvalid",
            message: "A message's id is a UUID its Client made.",
          });
        }
        if (Option.isNone(slot)) {
          return yield* new SendRefused({
            reason: "noHarness",
            message: "No Harness Adapter is registered, so no Harness can take a message.",
          });
        }
        const found = yield* projects.session(message.sessionId);
        if (Option.isNone(found)) {
          return yield* new SendRefused({
            reason: "sessionNotFound",
            message: "The Host has no such Session.",
          });
        }
        const conversation = { id: randomUUID(), harness: slot.value.id, conversationId: null };
        const turn = {
          id: TurnId.make(randomUUID()),
          conversation: conversation.id,
          startedAt: yield* Clock.currentTimeMillis,
          end: null,
        };
        const userMessage: ItemWrite = {
          id: message.itemId,
          rawId: null,
          turnId: turn.id,
          closing: "completed",
          content: new UserMessage({ text: message.text, sentBy: windowAccess }),
        };
        yield* records
          .save(message.sessionId, {
            conversations: [conversation],
            turns: [turn],
            newItems: [userMessage],
          })
          .pipe(
            Effect.mapError(
              (taken) =>
                new SendRefused({
                  reason: "itemIdTaken",
                  message: `The Session already holds a Session Item with the id ${taken.id}.`,
                }),
            ),
          );
        yield* FiberSet.run(
          running,
          runTurn({
            sessionId: message.sessionId,
            adapter: slot.value.adapter,
            start: {
              workingFolder: found.value.folder,
              message: { id: message.itemId, text: message.text },
            },
            turn,
            conversation,
            message: userMessage,
          }).pipe(Effect.provideService(SessionRecords, records)),
        );
      });

      return Sending.of({ send });
    }),
  );
}

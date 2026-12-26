/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id. The Turn it started takes its inputs from here while it runs, such
 * as the user's stop.
 */
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { randomUUID } from "node:crypto";

import type { ResumedConversation, TurnInput } from "./harness-contract.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "./session-records.ts";
import { SendRefused, TurnId, UserMessage } from "./shapes.ts";
import type { SendRefusal, SessionId, SessionItemId } from "./shapes.ts";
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

/** How long the Host waits, when it stops, for its running Turns to stop their Harness. */
export const stopGrace = Duration.seconds(10);

const refuse = (reason: SendRefusal, message: string) =>
  Effect.fail(new SendRefused({ reason, message }));

const resumeOf = (conversation: ConversationWrite): ResumedConversation | null =>
  conversation.conversationId === null
    ? null
    : { conversationId: conversation.conversationId, resumeAt: conversation.resumeAt };

export class Sending extends Context.Service<
  Sending,
  {
    readonly send: (message: Message) => Effect.Effect<void, SendRefused>;
    /**
     * Stops the Session's running Turn, also one that is still starting. When no Turn runs,
     * it does nothing.
     */
    readonly stop: (sessionId: SessionId) => Effect.Effect<void>;
  }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const records = yield* SessionRecords;
      // The running Turns, in a scope of their own. When the Host stops, each is told to stop
      // its Harness, and the Host waits for them a limited time only: the closing goes on by
      // itself while the Host ends.
      const turnsScope = yield* Scope.make();
      const running = yield* FiberSet.make<void>().pipe(Scope.provide(turnsScope));
      yield* Effect.addFinalizer(() =>
        Effect.forkDetach(Scope.close(turnsScope, Exit.void)).pipe(
          Effect.flatMap((closing) => Effect.timeoutOption(Fiber.await(closing), stopGrace)),
          Effect.asVoid,
        ),
      );
      // The last Turn of each Session, which a new Turn waits for: a Turn's end is saved
      // before its Harness Adapter has stopped what it ran.
      const lastTurns = new Map<SessionId, Fiber.Fiber<void>>();
      // The inputs of each Session's running Turn, from the moment its message is saved, so
      // that an input that arrives while the Turn starts waits for it.
      const turnInputs = new Map<SessionId, Queue.Queue<TurnInput>>();
      // One message at a time is checked and saved, so that two cannot start two Turns; a
      // stop waits for a message before it, so that it reaches the Turn that message started.
      const taking = yield* Semaphore.make(1);

      // The Harness and the Session's folder, unless the message is refused.
      const check = Effect.fnUntraced(function* (message: Message) {
        if (!clientMadeId.test(message.itemId)) {
          return yield* refuse("itemIdInvalid", "A message's id is a UUID its Client made.");
        }
        if (Option.isNone(slot)) {
          return yield* refuse(
            "noHarness",
            "No Harness Adapter is registered, so no Harness can take a message.",
          );
        }
        const found = yield* projects.session(message.sessionId);
        if (Option.isNone(found)) {
          return yield* refuse("sessionNotFound", "The Host has no such Session.");
        }
        if (yield* records.hasOpenTurn(message.sessionId)) {
          return yield* refuse(
            "turnRunning",
            "A Turn is running in the Session; a message can be sent when it has ended.",
          );
        }
        return { harness: slot.value, folder: found.value.folder };
      });

      const take = Effect.fn("Sending.take")(function* (message: Message) {
        const { folder, harness } = yield* check(message);
        // The Session's Harness Conversation on this Harness is resumed; a Session without
        // one starts a new one.
        const conversation = Option.getOrElse(
          yield* records.conversationOf(message.sessionId, harness.id),
          (): ConversationWrite => ({
            id: randomUUID(),
            harness: harness.id,
            conversationId: null,
            resumeAt: null,
          }),
        );
        const turn: TurnWrite = {
          id: TurnId.make(randomUUID()),
          conversation: conversation.id,
          startedAt: yield* Clock.currentTimeMillis,
          end: null,
          usage: null,
        };
        const userMessage: ItemWrite = {
          id: message.itemId,
          rawId: null,
          turnId: turn.id,
          closing: "completed",
          subagent: null,
          content: new UserMessage({ text: message.text, sentBy: windowAccess }),
        };
        yield* records
          .save(message.sessionId, {
            conversations: [conversation],
            turns: [turn],
            newItems: [userMessage],
          })
          .pipe(
            Effect.catchTag("ItemIdTaken", (taken) =>
              refuse(
                "itemIdTaken",
                `The Session already holds a Session Item with the id ${taken.id}.`,
              ),
            ),
          );
        const sessionId = message.sessionId;
        const before = lastTurns.get(sessionId);
        const inputs = yield* Queue.unbounded<TurnInput>();
        const turnRun = runTurn({
          sessionId: message.sessionId,
          adapter: harness.adapter,
          start: {
            workingFolder: folder,
            message: { id: message.itemId, text: message.text },
            resume: resumeOf(conversation),
          },
          inputs: Stream.fromQueue(inputs),
          turn,
          conversation,
          message: userMessage,
        }).pipe(Effect.provideService(SessionRecords, records));
        const fiber = yield* FiberSet.run(
          running,
          before === undefined ? turnRun : Effect.andThen(Fiber.await(before), turnRun),
        );
        lastTurns.set(sessionId, fiber);
        turnInputs.set(sessionId, inputs);
        fiber.addObserver(() => {
          if (lastTurns.get(sessionId) === fiber) {
            lastTurns.delete(sessionId);
          }
          if (turnInputs.get(sessionId) === inputs) {
            turnInputs.delete(sessionId);
          }
        });
      });

      // A message that was saved always starts its Turn, also when its Client goes away
      // meanwhile; otherwise its open Turn would refuse every later message.
      const send = (message: Message) => taking.withPermit(Effect.uninterruptible(take(message)));

      const stop = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.suspend(() => {
            const inputs = turnInputs.get(sessionId);
            return inputs === undefined
              ? Effect.void
              : Queue.offer(inputs, { _tag: "StopTurn" }).pipe(Effect.asVoid);
          }),
        );

      return Sending.of({ send, stop });
    }),
  );
}

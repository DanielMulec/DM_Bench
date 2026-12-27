import {
  Clock,
  Context,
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
import type { ConversationWrite, ItemWrite, TurnWrite } from "./session-records/changes.ts";
import { Settings } from "./settings.ts";
import { SessionSettings, TurnId, UserMessage } from "./shapes.ts";
import type {
  AnswerRefused,
  RenameRefused,
  SendRefused,
  SessionId,
  SessionItemId,
  SettingsRefused,
} from "./shapes.ts";
import { startTurn } from "./turns.ts";
import { takeAnswer } from "./sending/answers.ts";
import type { Answer } from "./sending/answers.ts";
import { deleteSession } from "./sending/deleting.ts";
import { nameWhenQuiet, titleCall } from "./sending/naming.ts";
import { refuse, refuseRequestOpen, refuseTaken, refuseWhileRunning } from "./sending/refusals.ts";
import {
  keepWhileRunning,
  stopForHost,
  stopGrace,
  stopOnce,
  turnsStopWithin,
} from "./sending/running-turns.ts";
import { settingsForTurn, takeSettings } from "./sending/settings-change.ts";
import type { ChangeOfSession } from "./sending/settings-change.ts";
import { sessionHere } from "./sending/state.ts";
import type { SendingState } from "./sending/state.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
const windowAccess = "window";

const clientMadeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
}

const resumeOf = (conversation: ConversationWrite): ResumedConversation | null =>
  conversation.conversationId === null
    ? null
    : { conversationId: conversation.conversationId, resumeAt: conversation.resumeAt };

/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id, with what the Session is set to. The Turn it started takes its inputs
 * from here while it runs: a further message, where the Harness takes one while a Turn runs,
 * the user's answers to its Harness Requests and the user's stop. A further message is saved
 * open in the running Turn and handed to it directly: no queue, no Receipt and no list of work
 * owed is kept for it. The message that gives a Session its first title also starts the one
 * title call that replaces it, beside the Turn.
 *
 * What a Session is set to is changed here too, so that a change and a Turn's start never
 * cross, and so is when the Session's title is written into its Harness Conversation: a Turn
 * that starts one hands it the title, and the Session's newest one is named while no Turn runs
 * in the Session, right after the title changed or else once the running Turn has ended and
 * its Harness Adapter has stopped what it ran; the Session's next Turn waits for that write.
 * A Session is deleted here too, so that a delete and a message never cross. A Turn that
 * waited for the one before it starts its Harness only while the Session is still here and
 * the Host does not stop.
 *
 * When the Host stops, each running Turn that no stop reached yet is stopped as the user stops
 * one, so that its Harness ends its work cleanly and keeps that it was stopped, and once they
 * have ended, the scope of the running Turns and title calls is closed, which stops whatever
 * still runs. The Host waits for all of it a limited time only: the closing goes on by itself
 * while the Host ends.
 */
export class Sending extends Context.Service<
  Sending,
  {
    /**
     * Sends the message. A message that was saved always starts its Turn or reaches the
     * running one, also when its Client goes away meanwhile.
     */
    readonly send: (message: Message) => Effect.Effect<void, SendRefused>;
    /**
     * Stops the Session's running Turn, also one that is still starting. When no Turn runs,
     * it does nothing.
     */
    readonly stop: (sessionId: SessionId) => Effect.Effect<void>;
    /** Hands the user's answer to the Turn that waits on the Harness Request. */
    readonly answer: (answer: Answer) => Effect.Effect<void, AnswerRefused>;
    /**
     * Changes what the Session is set to, from its next Turn on; no Turn starts between the
     * check and the save. It is refused while a Turn runs in the Session and for a value the
     * Harness Adapter does not declare, as a Permission Mode the Harness cannot run with the
     * picks the change makes. A change of the picks starts from the picks as the Client is
     * shown them, each that is no longer declared on Default, puts each pick it leaves
     * undeclared back on Default, as a thinking level the picked Model lacks, and saves a
     * Permission Mode the Harness cannot run with them as the one it falls back to, as the
     * Client is shown it. Any other change leaves the picks as saved, also one the Harness
     * does not offer at the moment.
     */
    readonly changeSettings: (change: ChangeOfSession) => Effect.Effect<void, SettingsRefused>;
    /**
     * Renames the Session as `Projects.rename` does, and writes the new title into its newest
     * Harness Conversation at once when no Turn runs in it; else once the running Turn has
     * ended. Both go to their end also when the Client goes away meanwhile.
     */
    readonly rename: (sessionId: SessionId, written: string) => Effect.Effect<void, RenameRefused>;
    /**
     * Deletes the Session: from its start on, a message, an answer and a change of what it is
     * set to are refused as for a Session the Host does not have, and no Turn and no name write
     * of it starts; its running Turn is stopped, its title call ended, and once they and its
     * name write are done, or the Host's limit for them is up, it is removed as
     * `SessionRecords.remove` does, and nothing a Turn reports later is saved for it. A rename
     * and a telling that it was seen, which change its row alone, still reach it until it is
     * removed. It runs to its end, also when its Client goes away, unless the Host's stop ends
     * it. A second delete waits for the first; a Session the Host does not have is left alone.
     */
    readonly delete: (sessionId: SessionId) => Effect.Effect<void>;
  }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const records = yield* SessionRecords;
      const settings = yield* Settings;
      const turnsScope = yield* Scope.make();
      const state: SendingState = {
        slot,
        projects,
        records,
        settings,
        running: yield* FiberSet.make<void>().pipe(Scope.provide(turnsScope)),
        taking: yield* Semaphore.make(1),
        lastTurns: new Map(),
        namings: new Map(),
        queuedNamings: new Set(),
        titleCalls: new Map(),
        deletions: new Map(),
        hostStops: false,
      };
      const { lastTurns, namings, running, taking } = state;

      const stopTurnsForHost = Effect.flatMap(
        taking.withPermit(
          Effect.suspend(() => {
            state.hostStops = true;
            const turns = [...lastTurns.values()].filter((last) => !last.stopping);
            return Effect.as(Effect.forEach(turns, stopForHost, { discard: true }), turns);
          }),
        ),
        (turns) => Fiber.awaitAll(turns.map((turn) => turn.fiber)),
      ).pipe(Effect.asVoid);
      yield* Effect.addFinalizer(() =>
        Effect.forkDetach(
          Effect.andThen(
            Effect.timeoutOption(stopTurnsForHost, turnsStopWithin),
            Scope.close(turnsScope, Exit.void),
          ),
        ).pipe(
          Effect.flatMap((closing) => Effect.timeoutOption(Fiber.await(closing), stopGrace)),
          Effect.asVoid,
        ),
      );

      const checkMessage = Effect.fnUntraced(function* (message: Message) {
        if (!clientMadeUuid.test(message.itemId)) {
          return yield* refuse("itemIdInvalid", "A message's id is a UUID its Client made.");
        }
        if (Option.isNone(slot)) {
          return yield* refuse(
            "noHarness",
            "No Harness Adapter is registered, so no Harness can take a message.",
          );
        }
        const found = yield* sessionHere(state, message.sessionId);
        if (Option.isNone(found)) {
          return yield* refuse("sessionNotFound", "The Host has no such Session.");
        }
        if (yield* records.hasOpenRequest(message.sessionId)) {
          return yield* refuseRequestOpen;
        }
        const turnOpen = yield* records.hasOpenTurn(message.sessionId);
        if (turnOpen) {
          yield* refuseWhileRunning(slot.value.adapter, message.text);
        }
        return { harness: slot.value, folder: found.value.folder, turnOpen };
      });

      const sendIntoRunningTurn = Effect.fnUntraced(function* (message: Message) {
        const last = lastTurns.get(message.sessionId);
        if (last === undefined) {
          return false;
        }
        if (last.stopping) {
          return yield* refuse(
            "turnRunning",
            "The Turn in the Session is being stopped; a message can be sent when it has ended.",
          );
        }
        const taking = yield* last
          .saveMessage({
            id: message.itemId,
            rawId: null,
            turnId: last.id,
            closing: null,
            subagent: null,
            content: new UserMessage({ text: message.text, sentBy: windowAccess }),
          })
          .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
        if (taking === "requestOpen") {
          return yield* refuseRequestOpen;
        }
        if (taking === "saved") {
          yield* Queue.offer(last.inputs, {
            _tag: "SendMessage",
            message: { id: message.itemId, text: message.text },
          });
        }
        return taking === "saved";
      });

      const take = Effect.fn("Sending.take")(function* (message: Message) {
        const { folder, harness, turnOpen } = yield* checkMessage(message);
        if (turnOpen && (yield* sendIntoRunningTurn(message))) {
          return;
        }
        const setTo = yield* settingsForTurn(state, message.sessionId);
        const resumable = Option.filter(
          yield* records.conversationOf(message.sessionId, harness.id),
          (kept) => kept.conversationId !== null,
        );
        const conversation = Option.getOrElse(resumable, (): ConversationWrite => ({
          id: randomUUID(),
          harness: harness.id,
          conversationId: null,
          resumeAt: null,
        }));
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
        const saved = yield* records
          .save(message.sessionId, {
            conversations: [conversation],
            turns: [turn],
            newItems: [userMessage],
          })
          .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
        const sessionId = message.sessionId;
        const resume = resumeOf(conversation);
        const titleAfterSave = Option.match(yield* projects.session(sessionId), {
          onNone: () => null,
          onSome: (found) => found.title,
        });
        if (resume === null) {
          yield* records.keepNameWritten(conversation.id, titleAfterSave);
        }
        const waitsFor = lastTurns.get(sessionId)?.fiber ?? namings.get(sessionId);
        const inputs = yield* Queue.unbounded<TurnInput>();
        const planOffOnceApproved = Effect.flatMap(settings.of(sessionId), (setTo) =>
          Option.isSome(setTo) && setTo.value.plan
            ? settings.save(
                sessionId,
                new SessionSettings({
                  permissionMode: setTo.value.permissionMode,
                  plan: false,
                  picks: setTo.value.picks,
                }),
              )
            : Effect.void,
        );
        const started = yield* startTurn({
          sessionId: message.sessionId,
          adapter: harness.adapter,
          start: {
            workingFolder: folder,
            message: { id: message.itemId, text: message.text },
            resume,
            title: titleAfterSave,
            permissionMode: setTo.permissionMode,
            plan: setTo.plan,
            picks: setTo.picks,
          },
          inputs: Stream.fromQueue(inputs),
          optionsAnswered: settings.answered,
          turn,
          conversation,
          message: userMessage,
          planApproved: planOffOnceApproved,
        }).pipe(Effect.provideService(SessionRecords, records));
        const nameAfterTurn = taking.withPermit(
          Effect.suspend(() => {
            if (lastTurns.get(sessionId)?.id !== turn.id) {
              return Effect.void;
            }
            lastTurns.delete(sessionId);
            return nameWhenQuiet(state, sessionId);
          }),
        );
        const runIfStillHere = Effect.flatMap(
          taking.withPermit(sessionHere(state, sessionId)),
          (here) => (Option.isSome(here) && !state.hostStops ? started.run : Effect.void),
        );
        const fiber = yield* FiberSet.run(
          running,
          Effect.andThen(
            waitsFor === undefined
              ? started.run
              : Effect.andThen(Fiber.await(waitsFor), runIfStillHere),
            nameAfterTurn,
          ),
        );
        lastTurns.set(sessionId, {
          id: turn.id,
          fiber,
          inputs,
          saveMessage: started.saveMessage,
          stopForHost: started.stopForHost,
          answered: new Set(),
          stopping: false,
        });
        fiber.addObserver(() => {
          if (lastTurns.get(sessionId)?.fiber === fiber) {
            lastTurns.delete(sessionId);
          }
        });
        const { makeTitle } = harness.adapter;
        if (saved.firstTitle !== null && makeTitle !== undefined) {
          const calling = yield* FiberSet.run(
            running,
            titleCall(state, sessionId, saved.firstTitle, makeTitle, message.text),
          );
          keepWhileRunning(state.titleCalls, sessionId, calling);
        }
      });

      const send = (message: Message) => taking.withPermit(Effect.uninterruptible(take(message)));

      const stop = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.suspend(() => {
            const last = lastTurns.get(sessionId);
            return last === undefined ? Effect.void : stopOnce(last);
          }),
        );

      const answer = (given: Answer) => taking.withPermit(takeAnswer(state, given));

      const changeSettings = (change: ChangeOfSession) =>
        taking.withPermit(takeSettings(state, change));

      const rename = (sessionId: SessionId, written: string) =>
        Effect.uninterruptible(
          Effect.andThen(
            projects.rename(sessionId, written),
            taking.withPermit(nameWhenQuiet(state, sessionId)),
          ),
        );

      return Sending.of({
        send,
        stop,
        answer,
        changeSettings,
        rename,
        delete: (sessionId) => deleteSession(state, sessionId),
      });
    }),
  );
}

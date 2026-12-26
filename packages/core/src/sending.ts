/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id, with what the Session is set to. The Turn it started takes its inputs
 * from here while it runs: the user's answers to its Harness Requests and the user's stop.
 * What a Session is set to is changed here too, so that a change and a Turn's start never
 * cross.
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
  Schema,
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
import { Settings } from "./settings.ts";
import {
  AnswerRefused,
  Deny,
  KeepPlanning,
  PermissionAnswer,
  PlanAnswer,
  SendRefused,
  SessionSettings,
  SettingsRefused,
  TurnId,
  UserMessage,
} from "./shapes.ts";
import type {
  AnswerRefusal,
  AskedQuestion,
  HarnessDeclarations,
  HarnessRequest,
  QuestionAnswer,
  RequestAnswer,
  SendRefusal,
  SessionId,
  SessionItem,
  SessionItemId,
  SettingsChange,
  SettingsRefusal,
} from "./shapes.ts";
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

/** The user's answer to a Harness Request of a Session. */
export interface Answer {
  readonly sessionId: SessionId;
  /** The Session Item of the request. */
  readonly itemId: SessionItemId;
  readonly answer: RequestAnswer;
}

/** A change of what a Session is set to, named by its Session. */
type ChangeOfSession = SettingsChange & { readonly sessionId: SessionId };

/** How long the Host waits, when it stops, for its running Turns to stop their Harness. */
const stopGrace = Duration.seconds(10);

const refuse = (reason: SendRefusal, message: string) =>
  Effect.fail(new SendRefused({ reason, message }));

const refuseAnswer = (reason: AnswerRefusal, message: string) =>
  Effect.fail(new AnswerRefused({ reason, message }));

const refuseSettings = (reason: SettingsRefusal, message: string) =>
  Effect.fail(new SettingsRefused({ reason, message }));

const notTheAnswer = (answer: RequestAnswer) =>
  `The Harness Request does not offer the answer ${answer._tag}.`;

// Why the answer does not answer the question: one option, several only where the question
// allows them, each one it offers, or the user's own text; undefined when it answers it.
const notAnswering = (question: AskedQuestion, answer: QuestionAnswer): string | undefined => {
  if (answer._tag === "OwnAnswer") {
    return answer.text.trim().length === 0
      ? `The own answer to "${question.header}" is empty.`
      : undefined;
  }
  const offered = new Set(question.options.map((option) => option.label));
  const picked = new Set(answer.labels);
  if (picked.size === 0 || picked.size !== answer.labels.length) {
    return `The answer to "${question.header}" picks no option, or one twice.`;
  }
  if (picked.size > 1 && !question.multiSelect) {
    return `The question "${question.header}" takes one option only.`;
  }
  return answer.labels.every((label) => offered.has(label))
    ? undefined
    : `The answer to "${question.header}" picks an option the question does not offer.`;
};

/**
 * Why the request does not offer the answer, or undefined when it does: each variant of a
 * Harness Request offers its own, and a question offers only an answer to every question.
 */
const notOffered = (request: HarnessRequest, answer: RequestAnswer): string | undefined => {
  switch (request.request._tag) {
    case "Permission":
      return Schema.is(PermissionAnswer)(answer) ? undefined : notTheAnswer(answer);
    case "PlanApproval":
      return Schema.is(PlanAnswer)(answer) ? undefined : notTheAnswer(answer);
    case "Question": {
      if (answer._tag !== "QuestionAnswers") {
        return notTheAnswer(answer);
      }
      const { questions } = request.request;
      if (answer.answers.length !== questions.length) {
        return `The Harness Request holds ${questions.length} questions and the answer answers ${answer.answers.length}.`;
      }
      return questions
        .map((question, index) => {
          const given = answer.answers[index];
          return given === undefined ? undefined : notAnswering(question, given);
        })
        .find((reason) => reason !== undefined);
    }
  }
};

const withoutEmptyWords = (words: string | null): string | null =>
  words !== null && words.trim().length === 0 ? null : words;

// Words that say nothing are no words.
const tidiedAnswer = (answer: RequestAnswer): RequestAnswer => {
  switch (answer._tag) {
    case "Deny":
      return new Deny({ words: withoutEmptyWords(answer.words) });
    case "KeepPlanning":
      return new KeepPlanning({ words: withoutEmptyWords(answer.words) });
    default:
      return answer;
  }
};

/** The last Turn of a Session, as Sending holds it while it runs. */
interface LastTurn {
  readonly id: TurnId;
  readonly fiber: Fiber.Fiber<void>;
  readonly inputs: Queue.Queue<TurnInput>;
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Whether the user's stop was handed to the Turn, after which it takes no answer. */
  stopping: boolean;
}

// The Turn that waits on the Harness Request `item` for the answer: the Session's last Turn
// `last`, unless the answer cannot be given.
const waitingTurn = (
  item: SessionItem | undefined,
  last: LastTurn | undefined,
  answer: RequestAnswer,
): Effect.Effect<LastTurn, AnswerRefused> => {
  if (item?.content._tag !== "HarnessRequest") {
    return refuseAnswer("requestNotFound", "The Session holds no such Harness Request.");
  }
  if (item.closing !== null || last?.answered.has(item.id) === true) {
    return refuseAnswer(
      "requestNotOpen",
      "The Harness Request is no longer open, so it takes no answer.",
    );
  }
  const notOfferedBecause = notOffered(item.content, answer);
  if (notOfferedBecause !== undefined) {
    return refuseAnswer("answerNotOffered", notOfferedBecause);
  }
  return last === undefined || last.id !== item.turnId || last.stopping
    ? refuseAnswer("noTurnWaiting", "No Turn waits on the Harness Request.")
    : Effect.succeed(last);
};

/**
 * Why the change names a value the Harness Adapter does not declare, or undefined when it
 * names none. Plan can always be off; it can be on only where the Harness Adapter declares it.
 */
const undeclaredIn = (
  change: ChangeOfSession,
  declared: HarnessDeclarations,
): string | undefined => {
  if (
    change.permissionMode !== undefined &&
    !declared.permissionModes.includes(change.permissionMode)
  ) {
    return `The Harness Adapter does not declare the Permission Mode ${change.permissionMode}.`;
  }
  return change.plan === true && !declared.plan
    ? "The Harness Adapter does not declare Plan."
    : undefined;
};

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
    /** Hands the user's answer to the Turn that waits on the Harness Request. */
    readonly answer: (answer: Answer) => Effect.Effect<void, AnswerRefused>;
    /**
     * Changes what the Session is set to, from its next Turn on. It is refused while a Turn
     * runs in the Session and for a value the Harness Adapter does not declare.
     */
    readonly changeSettings: (change: ChangeOfSession) => Effect.Effect<void, SettingsRefused>;
  }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const records = yield* SessionRecords;
      const settings = yield* Settings;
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
      // The last Turn of each Session, from the moment its message is saved: its fiber, which
      // a new Turn waits for, since a Turn's end is saved before its Harness Adapter has
      // stopped what it ran; and its inputs, where an input that arrives while the Turn
      // starts waits for it.
      const lastTurns = new Map<SessionId, LastTurn>();
      // One message at a time is checked and saved, so that two cannot start two Turns; a
      // stop or an answer waits for a message before it, so that it reaches the Turn that
      // message started.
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
        if (yield* records.hasOpenRequest(message.sessionId)) {
          return yield* refuse(
            "requestOpen",
            "A Harness Request waits for its answer in the Session; a message can be sent once it is answered.",
          );
        }
        if (yield* records.hasOpenTurn(message.sessionId)) {
          return yield* refuse(
            "turnRunning",
            "A Turn is running in the Session; a message can be sent when it has ended.",
          );
        }
        return { harness: slot.value, folder: found.value.folder };
      });

      // What the Session is set to, read as its Turn starts; no change crosses it.
      const settingsFor = (sessionId: SessionId) =>
        Effect.flatMap(
          settings.of(sessionId),
          Option.match({
            onNone: () => refuse("sessionNotFound", "The Host has no such Session."),
            onSome: Effect.succeed,
          }),
        );

      const take = Effect.fn("Sending.take")(function* (message: Message) {
        const { folder, harness } = yield* check(message);
        const setTo = yield* settingsFor(message.sessionId);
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
        const before = lastTurns.get(sessionId)?.fiber;
        const inputs = yield* Queue.unbounded<TurnInput>();
        const turnRun = runTurn({
          sessionId: message.sessionId,
          adapter: harness.adapter,
          start: {
            workingFolder: folder,
            message: { id: message.itemId, text: message.text },
            resume: resumeOf(conversation),
            permissionMode: setTo.permissionMode,
            plan: setTo.plan,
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
        lastTurns.set(sessionId, {
          id: turn.id,
          fiber,
          inputs,
          answered: new Set(),
          stopping: false,
        });
        fiber.addObserver(() => {
          if (lastTurns.get(sessionId)?.fiber === fiber) {
            lastTurns.delete(sessionId);
          }
        });
      });

      // A message that was saved always starts its Turn, also when its Client goes away
      // meanwhile; otherwise its open Turn would refuse every later message.
      const send = (message: Message) => taking.withPermit(Effect.uninterruptible(take(message)));

      const stop = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.suspend(() => {
            const last = lastTurns.get(sessionId);
            if (last === undefined) {
              return Effect.void;
            }
            last.stopping = true;
            return Queue.offer(last.inputs, { _tag: "StopTurn" }).pipe(Effect.asVoid);
          }),
        );

      const takeAnswer = Effect.fnUntraced(function* ({ answer, itemId, sessionId }: Answer) {
        if (Option.isNone(yield* projects.session(sessionId))) {
          return yield* refuseAnswer("sessionNotFound", "The Host has no such Session.");
        }
        const found = yield* records.item(sessionId, itemId);
        const turn = yield* waitingTurn(
          Option.getOrUndefined(found),
          lastTurns.get(sessionId),
          answer,
        );
        turn.answered.add(itemId);
        yield* Queue.offer(turn.inputs, {
          _tag: "AnswerRequest",
          request: itemId,
          answer: tidiedAnswer(answer),
        });
        // An approved plan is carried out in the Session's Permission Mode: Plan is off from
        // now on. A plan that arrived with Plan off leaves it off.
        const setTo = yield* settings.of(sessionId);
        if (answer._tag === "Approve" && Option.isSome(setTo) && setTo.value.plan) {
          yield* settings.save(
            sessionId,
            new SessionSettings({ permissionMode: setTo.value.permissionMode, plan: false }),
          );
        }
      });

      // An answer the Turn took also turns Plan off when it approves a plan, also when its
      // Client goes away meanwhile.
      const answer = (given: Answer) =>
        taking.withPermit(Effect.uninterruptible(takeAnswer(given)));

      const takeSettings = Effect.fnUntraced(function* (change: ChangeOfSession) {
        const current = yield* settings.of(change.sessionId);
        if (Option.isNone(current)) {
          return yield* refuseSettings("sessionNotFound", "The Host has no such Session.");
        }
        if (yield* records.hasOpenTurn(change.sessionId)) {
          return yield* refuseSettings(
            "turnRunning",
            "A Turn is running in the Session; what it is set to can be changed when the Turn has ended.",
          );
        }
        const notDeclared = undeclaredIn(change, settings.declared);
        if (notDeclared !== undefined) {
          return yield* refuseSettings("notDeclared", notDeclared);
        }
        const changed = new SessionSettings({
          permissionMode: change.permissionMode ?? current.value.permissionMode,
          plan: change.plan ?? current.value.plan,
        });
        yield* settings.save(change.sessionId, changed);
      });

      // Under the same permit as a message, so that no Turn starts between the check and the
      // save.
      const changeSettings = (change: ChangeOfSession) => taking.withPermit(takeSettings(change));

      return Sending.of({ send, stop, answer, changeSettings });
    }),
  );
}

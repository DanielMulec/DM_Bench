/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id, with what the Session is set to. The Turn it started takes its inputs
 * from here while it runs: a further message, where the Harness takes one while a Turn runs,
 * the user's answers to its Harness Requests and the user's stop. A further message is saved
 * open in the running Turn and handed to it directly: no queue, no Receipt and no list of work
 * owed is kept for it. The message that gives a Session its first title also starts the one
 * title call that replaces it, beside the Turn.
 * What a Session is set to is changed here too, so that a change and a Turn's start never
 * cross, and so is when the Session's title is written into its Harness Conversation: a Turn
 * that starts one hands it the title, and the Session's newest one is named while no Turn runs
 * in the Session, right after the title changed or else once the running Turn has ended and
 * its Harness Adapter has stopped what it ran; the Session's next Turn waits for that write.
 * A Session is deleted here too, so that a delete and a message never cross: once the delete
 * has begun, the Session takes no message; a Turn a message started before it is stopped, and
 * the Session is removed once that Turn, its title call and its name write are done.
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

import { writeName } from "./conversation-names.ts";
import type { HarnessAdapter, ResumedConversation, TurnInput } from "./harness-contract.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import type {
  ConversationWrite,
  ItemIdTaken,
  ItemWrite,
  TurnWrite,
} from "./session-records/changes.ts";
import { Settings } from "./settings.ts";
import type { Declarations } from "./settings.ts";
import {
  AnswerRefused,
  Deny,
  KeepPlanning,
  SendRefused,
  SessionSettings,
  SettingsRefused,
  startsWithSlashCommand,
  takesKindOf,
  TurnId,
  UserMessage,
} from "./shapes.ts";
import type {
  AnswerRefusal,
  RenameRefused,
  AskedQuestion,
  HarnessDeclarations,
  HarnessRequest,
  OptionPicks,
  QuestionAnswer,
  RequestAnswer,
  SendRefusal,
  SessionId,
  SessionItem,
  SessionItemId,
  SettingsChange,
  SettingsRefusal,
} from "./shapes.ts";
import { madeTitle } from "./titles.ts";
import { startTurn } from "./turns.ts";
import type { StartedTurn } from "./turns.ts";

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

/**
 * How long the Host waits, when it stops, for its running Turns and title calls to stop their
 * Harness, and a delete for the Session's Turn, title call and name write to end.
 */
const stopGrace = Duration.seconds(10);

/**
 * How long the Host's stop gives its running Turns to end once it handed them its stop, out of
 * `stopGrace`: a Harness Adapter ends a stopped Turn within a limited time of its own, and the
 * rest of `stopGrace` goes to closing what is left.
 */
const turnsStopWithin = Duration.seconds(6);

// Hands the Host's stop to the Turn, unless its end is saved already: it ends the Harness's work
// as the user's stop does, so that the Harness keeps in its conversation that its work was
// stopped, and the Turn is left to the Host's next start.
const stopForHost = (last: LastTurn) => last.stopForHost(stopOnce(last));

// Keeps the Session's fiber under its id from its start until it ends, unless a later fiber
// of the Session took its place meanwhile.
const keepWhileRunning = (
  fibers: Map<SessionId, Fiber.Fiber<void>>,
  sessionId: SessionId,
  fiber: Fiber.Fiber<void>,
) => {
  fibers.set(sessionId, fiber);
  fiber.addObserver(() => {
    if (fibers.get(sessionId) === fiber) {
      fibers.delete(sessionId);
    }
  });
};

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
const notOffered = ({ request }: HarnessRequest, answer: RequestAnswer): string | undefined => {
  if (!takesKindOf(request, answer)) {
    return notTheAnswer(answer);
  }
  if (request._tag !== "Question" || answer._tag !== "QuestionAnswers") {
    return undefined;
  }
  const { questions } = request;
  if (answer.answers.length !== questions.length) {
    return `The Harness Request holds ${questions.length} questions and the answer answers ${answer.answers.length}.`;
  }
  return questions
    .map((question, index) => {
      const given = answer.answers[index];
      return given === undefined ? undefined : notAnswering(question, given);
    })
    .find((reason) => reason !== undefined);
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

const refuseTaken = (taken: ItemIdTaken) =>
  refuse("itemIdTaken", `The Session already holds a Session Item with the id ${taken.id}.`);

const refuseRequestOpen = refuse(
  "requestOpen",
  "A Harness Request waits for its answer in the Session; a message can be sent once it is answered.",
);

/**
 * Refuses a message while a Turn runs, unless the Harness Adapter declares that its Harness
 * takes one, and a message that starts with a Slash Command, which is not dropped
 * into running work.
 */
const refuseWhileRunning = (adapter: HarnessAdapter, text: string) => {
  if (!adapter.capabilities.includes("messageWhileTurnRuns")) {
    return refuse(
      "turnRunning",
      "A Turn is running in the Session; a message can be sent when it has ended.",
    );
  }
  return startsWithSlashCommand(text)
    ? refuse(
        "slashCommandWhileTurnRuns",
        "A Turn is running in the Session; a message that starts with a Slash Command can be sent when it has ended.",
      )
    : Effect.void;
};

/** The last Turn of a Session, as Sending holds it while it runs. */
interface LastTurn {
  readonly id: TurnId;
  readonly fiber: Fiber.Fiber<void>;
  readonly inputs: Queue.Queue<TurnInput>;
  /** Saves a further message open in the Turn, unless the Turn has ended or waits on a request. */
  readonly saveMessage: StartedTurn["saveMessage"];
  /** Hands the Turn the Host's stop, unless its end is saved already. */
  readonly stopForHost: StartedTurn["stopForHost"];
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Whether the user's stop was handed to the Turn, after which it takes no answer. */
  stopping: boolean;
}

// Hands the user's stop to the Turn, once, in one step: from then on it takes no answer and
// no message.
const stopOnce = (last: LastTurn) =>
  Effect.sync(() => {
    if (!last.stopping) {
      last.stopping = true;
      Queue.offerUnsafe(last.inputs, { _tag: "StopTurn" });
    }
  });

/** What a delete waits for, of what the Session runs as it begins. */
interface RunningForSession {
  /** Its last Turn, which ends once its Harness Adapter has stopped what it ran. */
  readonly turn: LastTurn | undefined;
  /** Its title call on its way, which the delete ends. */
  readonly titleCall: Fiber.Fiber<void> | undefined;
  /** Its name write on its way, which is bounded by its own limit. */
  readonly naming: Fiber.Fiber<void> | undefined;
}

// Ends the title call, and waits for it, for the Turn to end with what its Harness Adapter ran
// and for the name write.
const endRunning = ({ naming, titleCall, turn }: RunningForSession): Effect.Effect<void> =>
  Effect.all(
    [
      ...(turn === undefined ? [] : [Fiber.await(turn.fiber)]),
      ...(titleCall === undefined ? [] : [Fiber.interrupt(titleCall)]),
      ...(naming === undefined ? [] : [Fiber.await(naming)]),
    ],
    { concurrency: "unbounded", discard: true },
  );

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
 * names none. A Permission Mode has to be declared, and not as one the Harness cannot run
 * with the picks the change makes. Plan can always be off; it can be on only where the
 * Harness Adapter declares it. Any Harness Option can be put back on Default; a pick has to be
 * among the values declared for the picks the change makes.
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
  if (
    change.permissionMode !== undefined &&
    declared.unsupportedModes.includes(change.permissionMode)
  ) {
    return `The Harness does not report that it can run the Permission Mode ${change.permissionMode} with the Session's picks, such as its Model.`;
  }
  if (change.plan === true && !declared.plan) {
    return "The Harness Adapter does not declare Plan.";
  }
  for (const [option, value] of Object.entries(change.picks ?? {})) {
    const offered = declared.options.find(({ id }) => id === option);
    if (value !== null && offered === undefined) {
      return `The Harness Adapter does not declare the Harness Option ${option}.`;
    }
    if (value !== null && !offered?.values.some(({ id }) => id === value)) {
      return `The Harness Adapter does not declare the value ${value} of the Harness Option ${option}.`;
    }
  }
  return undefined;
};

// The picks with the change's picks applied: a pick of null leaves its option on Default.
const picksWith = (picks: OptionPicks, change: SettingsChange["picks"]): OptionPicks => {
  const applied: Record<string, string> = { ...picks };
  for (const [option, value] of Object.entries(change ?? {})) {
    if (value === null) {
      delete applied[option];
    } else {
      applied[option] = value;
    }
  }
  return applied;
};

/**
 * What the Session is set to with the change: as the change's values are checked, and as it
 * is saved. A change of the picks starts from the picks as the Client is shown them, each
 * that is no longer declared on Default, puts each pick it leaves undeclared back on
 * Default, as a thinking level the picked Model lacks, and saves a Permission Mode the
 * Harness cannot run with them as the one it falls back to, as the Client is shown it. Any
 * other change leaves the picks as saved, also one the Harness does not offer at the moment.
 */
const withChange = (
  current: SessionSettings,
  change: ChangeOfSession,
  now: Declarations,
): { readonly changed: SessionSettings; readonly saved: SessionSettings } => {
  const changed = new SessionSettings({
    permissionMode: change.permissionMode ?? current.permissionMode,
    plan: change.plan ?? current.plan,
    picks:
      change.picks === undefined
        ? current.picks
        : picksWith(now.settle(current).settings.picks, change.picks),
  });
  return {
    changed,
    saved: change.picks === undefined ? changed : now.settle(changed).settings,
  };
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
    /**
     * Renames the Session as `Projects.rename` does, and writes the new title into its newest
     * Harness Conversation at once when no Turn runs in it; else once the running Turn has
     * ended.
     */
    readonly rename: (sessionId: SessionId, written: string) => Effect.Effect<void, RenameRefused>;
    /**
     * Deletes the Session: from its start on, a message, an answer and a change of what it is
     * set to are refused as for a Session the Host does not have, and no Turn and no name write
     * of it starts; its running Turn is stopped, its title call ended, and once they and its
     * name write are done, or the Host's limit for them is up, it is removed as
     * `SessionRecords.remove` does. A rename and a telling that it was seen, which change its
     * row alone, still reach it until it is removed. It runs to its end, also when its Client
     * goes away. A second delete waits for the first; a Session the Host does not have is left
     * alone.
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
      // The running Turns and title calls, in a scope of their own. When the Host stops, each
      // running Turn is stopped as the user stops one, so that its Harness ends its work
      // cleanly and keeps that it was stopped, and once they have ended, the scope is closed,
      // which stops whatever still runs. The Host waits for all of it a limited time only: the
      // closing goes on by itself while the Host ends.
      const turnsScope = yield* Scope.make();
      const running = yield* FiberSet.make<void>().pipe(Scope.provide(turnsScope));
      // Whether the Host stops, from which on no Turn starts its Harness.
      let hostStops = false;
      // The last Turn of each Session, from the moment its message is saved: its fiber, which
      // a new Turn waits for, since a Turn's end is saved before its Harness Adapter has
      // stopped what it ran; and its inputs, where an input that arrives while the Turn
      // starts waits for it.
      const lastTurns = new Map<SessionId, LastTurn>();
      // The name writes on their way, by Session, from the moment they start: the Session's
      // next Turn waits for its write, so that no Harness process has the conversation open
      // while it is named. A write is queued until it begins, when it reads the title it
      // writes, the newest; while one is queued, a further title change queues no other.
      const namings = new Map<SessionId, Fiber.Fiber<void>>();
      const queuedNamings = new Set<SessionId>();
      // The title call of each Session on its way, from its start, which a delete ends.
      const titleCalls = new Map<SessionId, Fiber.Fiber<void>>();
      // The deletes on their way, by Session, from their start until the Session is gone from
      // the database: meanwhile the Session takes no message, and a second delete waits.
      const deletions = new Map<SessionId, Fiber.Fiber<void>>();
      // One message at a time is checked and saved, so that two cannot start two Turns; a
      // stop or an answer waits for a message before it, so that it reaches the Turn that
      // message started. Whether a Turn runs in a Session, before a name write, is read under
      // it too.
      const taking = yield* Semaphore.make(1);

      // Hands the Host's stop to every running Turn that no stop reached yet, under the permit
      // where a message starts a Turn, and waits until they have ended. A Turn the user's stop
      // or a delete is stopping already is cut by the scope's close, as before.
      const stopTurnsForHost = Effect.flatMap(
        taking.withPermit(
          Effect.suspend(() => {
            hostStops = true;
            const turns = [...lastTurns.values()].filter((last) => !last.stopping);
            return Effect.as(Effect.forEach(turns, stopForHost, { discard: true }), turns);
          }),
        ),
        (turns) => Fiber.awaitAll(turns.map((turn) => turn.fiber)),
      ).pipe(Effect.asVoid);
      // The stop is handed out and waited for a limited time only, and the scope is closed
      // after it all the same.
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

      // The Session, unless the Host does not have it or is deleting it, which counts the same.
      // Under the permit of `taking`, where a delete begins.
      const sessionHere = (sessionId: SessionId) =>
        deletions.has(sessionId) ? Effect.succeedNone : projects.session(sessionId);

      // Starts writing the Session's title into its newest Harness Conversation, unless a Turn
      // runs in the Session, whose end does it, the Harness Adapter cannot name one, a write
      // is queued already, or the Session is being deleted; after the write on its way, if
      // there is one. Under the permit of `taking`.
      const nameWhenQuiet = (sessionId: SessionId) =>
        Effect.suspend(() => {
          const nameConversation = Option.getOrUndefined(slot)?.adapter.nameConversation;
          if (
            Option.isNone(slot) ||
            nameConversation === undefined ||
            lastTurns.has(sessionId) ||
            queuedNamings.has(sessionId) ||
            deletions.has(sessionId)
          ) {
            return Effect.void;
          }
          const before = namings.get(sessionId);
          queuedNamings.add(sessionId);
          // As the write begins, whether no Turn runs is read again under the permit: a Turn
          // that started meanwhile writes the title once it has ended, and a delete that began
          // meanwhile leaves nothing to name.
          const begin = taking.withPermit(
            Effect.sync(() => {
              queuedNamings.delete(sessionId);
              return !lastTurns.has(sessionId) && !deletions.has(sessionId);
            }),
          );
          const write = Effect.andThen(
            before === undefined ? Effect.void : Fiber.await(before),
            begin,
          ).pipe(
            Effect.flatMap((quiet) =>
              quiet
                ? writeName({
                    nameConversation,
                    projects,
                    records,
                    harness: slot.value.id,
                    sessionId,
                  })
                : Effect.void,
            ),
          );
          return FiberSet.run(running, write).pipe(
            Effect.tap((fiber) => Effect.sync(() => keepWhileRunning(namings, sessionId, fiber))),
            Effect.asVoid,
          );
        });

      // The Harness and the Session's folder, and whether a Turn is open in the Session,
      // unless the message is refused.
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
        const found = yield* sessionHere(message.sessionId);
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

      // Saves the message open in the Session's running Turn and hands it to that Turn; false
      // when the Turn has ended meanwhile, and the message starts a Turn of its own. A Turn
      // that is being stopped takes no message, nor one whose Harness Request opened
      // meanwhile. The Turn decides under its own lock whether the message came before its
      // end, so that a message it saved always holds its end up until the Harness took it.
      const sendInto = Effect.fnUntraced(function* (message: Message) {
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

      // What the Session is set to, read as its Turn starts, with each pick that is no
      // longer declared back on Default; no change crosses it.
      const settingsFor = (sessionId: SessionId) =>
        Effect.flatMap(
          settings.of(sessionId),
          Option.match({
            onNone: () => refuse("sessionNotFound", "The Host has no such Session."),
            onSome: (saved) =>
              Effect.map(settings.declarations, (now) => now.settle(saved).settings),
          }),
        );

      // Makes the title and gives it to the Session, unless the Session's title changed from
      // the one the call started from.
      const titleCall = (
        sessionId: SessionId,
        from: string,
        makeTitle: NonNullable<HarnessAdapter["makeTitle"]>,
        text: string,
      ) =>
        madeTitle(makeTitle, text).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (made) =>
                made === from
                  ? Effect.void
                  : Effect.flatMap(projects.replaceTitle(sessionId, from, made), (replaced) =>
                      replaced
                        ? taking.withPermit(nameWhenQuiet(sessionId))
                        : Effect.logInfo("The made title was dropped: the title had changed."),
                    ),
            }),
          ),
        );

      const take = Effect.fn("Sending.take")(function* (message: Message) {
        const { folder, harness, turnOpen } = yield* check(message);
        if (turnOpen && (yield* sendInto(message))) {
          return;
        }
        const setTo = yield* settingsFor(message.sessionId);
        // The Session's Harness Conversation on this Harness is resumed; a Session without one
        // the Harness named, as one whose first Turn was cut before the Harness settled a place
        // in it, starts a new one, so that each Turn names the conversation it ran on.
        const conversation = Option.getOrElse(
          Option.filter(
            yield* records.conversationOf(message.sessionId, harness.id),
            (kept) => kept.conversationId !== null,
          ),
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
        const saved = yield* records
          .save(message.sessionId, {
            conversations: [conversation],
            turns: [turn],
            newItems: [userMessage],
          })
          .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
        const sessionId = message.sessionId;
        // The title the Session has once its message is saved, which a Harness Conversation
        // that the Turn starts takes as its name.
        const resume = resumeOf(conversation);
        const title = Option.match(yield* projects.session(sessionId), {
          onNone: () => null,
          onSome: (found) => found.title,
        });
        if (resume === null) {
          yield* records.keepNameWritten(conversation.id, title);
        }
        // A Turn waits for the Session's Turn before it, or else for a name write on its way.
        const before = lastTurns.get(sessionId)?.fiber ?? namings.get(sessionId);
        const inputs = yield* Queue.unbounded<TurnInput>();
        // An approved plan is carried out in the Session's Permission Mode: once the Harness
        // reports a plan approved, Plan is off. A plan that arrived with Plan off leaves it off.
        const planApproved = Effect.flatMap(settings.of(sessionId), (setTo) =>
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
            title,
            permissionMode: setTo.permissionMode,
            plan: setTo.plan,
            picks: setTo.picks,
          },
          inputs: Stream.fromQueue(inputs),
          optionsAnswered: settings.answered,
          turn,
          conversation,
          message: userMessage,
          planApproved,
        }).pipe(Effect.provideService(SessionRecords, records));
        // Once the Turn has ended and its Harness Adapter has stopped what it ran, the Session's
        // title is written into its Harness Conversation, unless a later Turn is there.
        const afterTurn = taking.withPermit(
          Effect.suspend(() => {
            if (lastTurns.get(sessionId)?.id !== turn.id) {
              return Effect.void;
            }
            lastTurns.delete(sessionId);
            return nameWhenQuiet(sessionId);
          }),
        );
        // A Turn that waited for the one before it starts its Harness only while the Session is
        // still here and the Host does not stop, as read under the permit where a delete and
        // the Host's stop begin: a delete that began meanwhile leaves it nothing to run, also
        // once it has removed the Session, and the Host's stop leaves it to the next start.
        const runIfHere = Effect.flatMap(taking.withPermit(sessionHere(sessionId)), (here) =>
          Option.isSome(here) && !hostStops ? started.run : Effect.void,
        );
        const fiber = yield* FiberSet.run(
          running,
          Effect.andThen(
            before === undefined ? started.run : Effect.andThen(Fiber.await(before), runIfHere),
            afterTurn,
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
        // The message that gave the Session its first title starts the one title call, beside
        // the Turn, tracked with the running Turns from its start.
        const { makeTitle } = harness.adapter;
        if (saved.firstTitle !== null && makeTitle !== undefined) {
          const calling = yield* FiberSet.run(
            running,
            titleCall(sessionId, saved.firstTitle, makeTitle, message.text),
          );
          keepWhileRunning(titleCalls, sessionId, calling);
        }
      });

      // A message that was saved always starts its Turn or reaches the running one, also when
      // its Client goes away meanwhile; otherwise its open Turn would refuse every later
      // message, or it would stay open.
      const send = (message: Message) => taking.withPermit(Effect.uninterruptible(take(message)));

      const stop = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.suspend(() => {
            const last = lastTurns.get(sessionId);
            return last === undefined ? Effect.void : stopOnce(last);
          }),
        );

      const takeAnswer = Effect.fnUntraced(function* ({ answer, itemId, sessionId }: Answer) {
        if (Option.isNone(yield* sessionHere(sessionId))) {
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
      });

      const answer = (given: Answer) => taking.withPermit(takeAnswer(given));

      const takeSettings = Effect.fnUntraced(function* (change: ChangeOfSession) {
        const current = deletions.has(change.sessionId)
          ? Option.none()
          : yield* settings.of(change.sessionId);
        if (Option.isNone(current)) {
          return yield* refuseSettings("sessionNotFound", "The Host has no such Session.");
        }
        if (yield* records.hasOpenTurn(change.sessionId)) {
          return yield* refuseSettings(
            "turnRunning",
            "A Turn is running in the Session; what it is set to can be changed when the Turn has ended.",
          );
        }
        // One look at what is declared, for the check and the save alike.
        const now = yield* settings.declarations;
        const { changed, saved } = withChange(current.value, change, now);
        const notDeclared = undeclaredIn(change, now.declaredFor(changed.picks));
        if (notDeclared !== undefined) {
          return yield* refuseSettings("notDeclared", notDeclared);
        }
        yield* settings.save(change.sessionId, saved);
      });

      // Under the same permit as a message, so that no Turn starts between the check and the
      // save.
      const changeSettings = (change: ChangeOfSession) => taking.withPermit(takeSettings(change));

      // The rename and the write that follows it, also when the Client goes away meanwhile.
      const rename = (sessionId: SessionId, written: string) =>
        Effect.uninterruptible(
          Effect.andThen(
            projects.rename(sessionId, written),
            taking.withPermit(nameWhenQuiet(sessionId)),
          ),
        );

      // Waits for the Session's Turn to end and its Harness Adapter to stop what it ran, for
      // its title call to be ended and for its name write, a limited time only, and removes
      // the Session then; nothing that a Turn reports later is saved for it.
      const removeOnceStopped = (sessionId: SessionId, runningThen: RunningForSession) =>
        Effect.gen(function* () {
          const stopped = yield* Effect.timeoutOption(endRunning(runningThen), stopGrace);
          if (Option.isNone(stopped)) {
            yield* Effect.logWarning(
              "The deleted Session's Harness Adapter did not stop what it ran in time; the Session is removed all the same.",
            );
          }
          // Once begun, the removal and the end of the settings' streams go to their end.
          yield* Effect.uninterruptible(
            Effect.andThen(records.remove(sessionId), settings.gone(sessionId)),
          );
        });

      // Begins under the permit, where a message is checked, so that a message before it
      // started the Turn it stops, and one after it finds the Session gone. The removal runs
      // in the scope of the running Turns, tracked from its start: a second delete waits for
      // it, and the Host's stop ends it.
      const beginDelete = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const onItsWay = deletions.get(sessionId);
              if (onItsWay !== undefined) {
                return Option.some(onItsWay);
              }
              if (Option.isNone(yield* projects.session(sessionId))) {
                return Option.none<Fiber.Fiber<void>>();
              }
              const turn = lastTurns.get(sessionId);
              if (turn !== undefined) {
                yield* stopOnce(turn);
              }
              const removal = yield* FiberSet.run(
                running,
                removeOnceStopped(sessionId, {
                  turn,
                  titleCall: titleCalls.get(sessionId),
                  naming: namings.get(sessionId),
                }),
              );
              keepWhileRunning(deletions, sessionId, removal);
              return Option.some(removal);
            }),
          ),
        );

      const deleteSession = (sessionId: SessionId) =>
        Effect.flatMap(
          beginDelete(sessionId),
          Option.match({ onNone: () => Effect.void, onSome: Fiber.join }),
        );

      return Sending.of({ send, stop, answer, changeSettings, rename, delete: deleteSession });
    }),
  );
}

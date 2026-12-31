import { Effect, Option, Queue, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import type { KeepReceipt } from "../receipts.ts";
import type { ItemWrite, SavedBeside } from "../session-records/changes.ts";
import { PermissionMode, RequestAnswer, SessionItemId, takesKindOf } from "../shapes.ts";
import type {
  AnswerRefused,
  AskedQuestion,
  HarnessRequest,
  QuestionAnswer,
  SessionId,
  SessionItem,
} from "../shapes.ts";
import { answerRequest } from "./client-requests.ts";
import type { Answer } from "./client-requests.ts";
import { answerAsMessage } from "./answer-messages.ts";
import { answeredItem } from "./answered-item.ts";
import { questionsLeftOpen } from "./left-questions.ts";
import type { Message } from "./message.ts";
import { askTheStream } from "./next-turn.ts";
import type { Asked } from "./next-turn.ts";
import { refuseAnswer, refuseAnswerForNow } from "./refusals.ts";
import { inStepsUnderItsId } from "./send-lane.ts";
import { openRequestOn, turnRuns } from "./stream-state.ts";
import { taskOfSubagent } from "./stream-tasks.ts";
import type { AnsweredRequest, StreamState } from "./stream-state.ts";
import { sameAnswer, tellUnconfirmed, tidiedAnswer } from "./unconfirmed-answers.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

const notTheAnswer = (answer: RequestAnswer) =>
  `The Harness Request does not offer the answer ${answer._tag}.`;

const whyNotAnswering = (question: AskedQuestion, answer: QuestionAnswer): string | undefined => {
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

const whyNotOffered = (
  request: HarnessRequest["request"],
  answer: RequestAnswer,
): string | undefined => {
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
      return given === undefined ? undefined : whyNotAnswering(question, given);
    })
    .find((reason) => reason !== undefined);
};

const refuseNotOpen = refuseAnswer(
  "requestNotOpen",
  "The Harness Request is no longer open, so it takes no answer.",
);

const refuseNotWaitedFor = Effect.fnUntraced(function* (
  { hostStops, records, streams }: SendingState,
  sessionId: SessionId,
) {
  const running = yield* records.openTurnOf(sessionId);
  const turn = Option.isSome(running)
    ? yield* records.turn(sessionId, running.value)
    : Option.none();
  const stoppedByTheUser = Option.exists(turn, ({ stopping }) => stopping);
  const message = "No Turn waits on the Harness Request.";
  const endedByItself = streams.get(sessionId)?.endedBeforeTheHostStop === true;
  return yield* hostStops && !stoppedByTheUser && !endedByItself
    ? refuseAnswerForNow(message)
    : refuseAnswer("noTurnWaiting", message);
});

const isWaitedFor = (item: SessionItem, stream: StreamState | undefined): boolean => {
  if (stream === undefined || stream.phase !== "open" || stream.turn.stopping) {
    return false;
  }
  const ofTask = taskOfSubagent(stream, item.subagent);
  return ofTask === undefined
    ? turnRuns(stream) && stream.turn.started.id === item.turnId
    : ofTask.holder.id === item.turnId && stream.tasks.has(ofTask.task);
};

const checkItTakes = (
  state: SendingState,
  sessionId: SessionId,
  item: SessionItem | undefined,
  answer: RequestAnswer,
): Effect.Effect<void, AnswerRefused> => {
  if (item?.content._tag !== "HarnessRequest") {
    return refuseAnswer("requestNotFound", "The Session holds no such Harness Request.");
  }
  if (item.closing !== null) {
    return refuseNotOpen;
  }
  const notOfferedBecause = whyNotOffered(item.content.request, answer);
  if (notOfferedBecause !== undefined) {
    return refuseAnswer("answerNotOffered", notOfferedBecause);
  }
  return isWaitedFor(item, state.streams.get(sessionId))
    ? Effect.void
    : refuseNotWaitedFor(state, sessionId);
};

// Until the Harness takes an approved plan's mode, the running Turn's mode is not known, unless it
// is the mode the Turn ran in: a Claude Code that does not take it asks at least as much (#46). A
// subagent's plan too, as its mode is the process's (#94).
const approvesInAnotherMode = (
  answer: RequestAnswer,
  permissionMode: PermissionMode,
  stream: StreamState,
): boolean =>
  answer._tag === "Approve" &&
  turnRuns(stream) &&
  stream.turn.started.permissionMode() !== permissionMode;

const givenBefore = (item: SessionItem | undefined): RequestAnswer | null =>
  item?.content._tag === "HarnessRequest" ? item.content.request.answer : null;

const withTheAnswer = (item: ItemWrite, answer: RequestAnswer): ItemWrite =>
  item.content._tag === "HarnessRequest" ? answeredItem(item, item.content.request, answer) : item;

const answeredIn = (
  stream: StreamState,
  itemId: SessionItemId,
  answer: RequestAnswer,
): AnsweredRequest | undefined => {
  const found = openRequestOn(stream, itemId);
  return found === undefined
    ? undefined
    : { answered: withTheAnswer(found.open, answer), holder: found.holder };
};

const answers = owedPieces(
  "answerRequest",
  Schema.Struct({
    request: SessionItemId,
    answer: RequestAnswer,
    permissionMode: PermissionMode,
  }),
);

export const answersKind = answers.name;

export interface AnswerToTake extends Answer {
  /** `Message.answered` of the message the answer goes as, where it goes as one. */
  readonly hostAnswered: Message["answered"];
}

const saveAnswer = Effect.fnUntraced(function* (
  state: SendingState,
  given: AnswerToTake,
  asked: Asked | undefined,
  keep: KeepReceipt<void>,
) {
  const { answer, itemId, sessionId } = given;
  const here = yield* sessionHere(state, sessionId);
  const setTo = Option.isSome(here) ? yield* state.settings.settledNow(sessionId) : Option.none();
  if (Option.isNone(here) || Option.isNone(setTo)) {
    return yield* refuseAnswer("sessionNotFound", "The Host has no such Session.");
  }
  const left = (yield* questionsLeftOpen(state, sessionId)).find(({ item }) => item.id === itemId);
  if (left !== undefined) {
    const notOfferedBecause = whyNotOffered(left.request, answer);
    return notOfferedBecause === undefined && answer._tag === "QuestionAnswers"
      ? yield* answerAsMessage(
          state,
          {
            ...left,
            sessionId,
            answer,
            folder: here.value.folder,
            setTo: setTo.value.settings,
            hostAnswered: given.hostAnswered,
          },
          asked,
          keep,
        )
      : yield* refuseAnswer("answerNotOffered", notOfferedBecause ?? notTheAnswer(answer));
  }
  const stream = state.streams.get(sessionId);
  const { permissionMode } = setTo.value.settings;
  // An answer equal to the one given before is handed over no more (#100).
  const admits: Effect.Effect<boolean, AnswerRefused> = Effect.flatMap(
    state.records.item(sessionId, itemId),
    (found) => {
      const item = Option.getOrUndefined(found);
      const before = givenBefore(item);
      return before !== null && sameAnswer(before, answer)
        ? Effect.succeed(false)
        : Effect.as(checkItTakes(state, sessionId, item, answer), true);
    },
  );
  const answered = stream === undefined ? undefined : answeredIn(stream, itemId, answer);
  if (stream === undefined || answered === undefined) {
    yield* state.records.inOneStep(
      Effect.flatMap(admits, (isNew) => (isNew ? refuseNotOpen : keep())),
    );
    return undefined;
  }
  const losesItsMode = approvesInAnotherMode(answer, permissionMode, stream);
  const beside: SavedBeside<AnswerRefused> = {
    admits,
    keep: ({ admitted }) =>
      Effect.andThen(
        keep(),
        admitted
          ? state.owedWork.owe(sessionId, answers.owes({ request: itemId, answer, permissionMode }))
          : Effect.void,
      ),
  };
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (!(yield* stream.turn.started.saveAnswer({ ...answered, losesItsMode }, beside))) {
        return;
      }
      stream.unconfirmed.set(itemId, { ...answered, offered: false });
      if (losesItsMode) {
        stream.turn.pendingModeRequest = itemId;
      }
      yield* state.owedWork.wake(sessionId);
    }),
  );
  return undefined;
});

/**
 * Saves an answer as `Sending.answer` promises, words that say nothing taken as no words, and owes it to
 * the Harness with the Permission Mode the Session is set to at that moment. An answer equal to the one
 * the request was given is taken as given, and not handed again.
 */
export const takeAnswer = Effect.fn("Sending.takeAnswer")(function* (
  state: SendingState,
  given: AnswerToTake,
) {
  const request = answerRequest(given);
  const tidied = { ...given, answer: tidiedAnswer(given.answer) };
  const inSteps = Effect.gen(function* () {
    let asked: Asked | undefined;
    for (;;) {
      const toAsk = yield* state.receipts.once(request, (keep) =>
        state.taking.withPermit(saveAnswer(state, tidied, asked, keep)),
      );
      if (toAsk === undefined) {
        return;
      }
      asked = yield* askTheStream(state, toAsk);
    }
  });
  yield* inStepsUnderItsId(state.receipts, request, inSteps);
});

/**
 * Handing the Harness an answer, once: straight to the Harness Adapter of the stream on which it was
 * given, and to no later one, also ahead of a stop asked since, which goes behind it on the same way. A
 * stream that takes it no more leaves it unconfirmed.
 */
export const handingAnswers = (state: SendingState): OwedWorkKind =>
  answers.kind({
    atHostStart: "cancelled",
    carryOut: (sessionId, { answer, permissionMode, request }) =>
      state.taking.withPermit(
        Effect.suspend(() => {
          const stream = state.streams.get(sessionId);
          const waited = stream?.unconfirmed.get(request);
          if (stream === undefined || waited === undefined || waited.offered) {
            return Effect.void;
          }
          if (stream.phase === "ended" || stream.turn.stopHanded) {
            return tellUnconfirmed(stream, request, state.hostStops);
          }
          waited.offered = true;
          const input = { _tag: "AnswerRequest", request, answer, permissionMode } as const;
          return Effect.asVoid(Queue.offer(stream.given, { input, handed: null }));
        }),
      ),
  });

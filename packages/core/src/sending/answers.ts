import { Effect, Option, Queue } from "effect";

import { Deny, KeepPlanning, takesKindOf } from "../shapes.ts";
import type {
  AnswerRefused,
  AskedQuestion,
  HarnessRequest,
  PermissionMode,
  QuestionAnswer,
  RequestAnswer,
  SessionId,
  SessionItem,
  SessionItemId,
} from "../shapes.ts";
import { refuseAnswer } from "./refusals.ts";
import { settledSettings } from "./settings-change.ts";
import { turnRuns } from "./open-streams.ts";
import { taskOfSubagent } from "./stream-tasks.ts";
import type { StreamState } from "./open-streams.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

export interface Answer {
  readonly sessionId: SessionId;
  /** The Session Item of the request. */
  readonly itemId: SessionItemId;
  readonly answer: RequestAnswer;
}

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

const whyNotOffered = ({ request }: HarnessRequest, answer: RequestAnswer): string | undefined => {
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

const withoutEmptyWords = (words: string | null): string | null =>
  words !== null && words.trim().length === 0 ? null : words;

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

const waitingStream = (
  item: SessionItem | undefined,
  stream: StreamState | undefined,
  answer: RequestAnswer,
): Effect.Effect<StreamState, AnswerRefused> => {
  if (item?.content._tag !== "HarnessRequest") {
    return refuseAnswer("requestNotFound", "The Session holds no such Harness Request.");
  }
  if (item.closing !== null || stream?.answered.has(item.id) === true) {
    return refuseAnswer(
      "requestNotOpen",
      "The Harness Request is no longer open, so it takes no answer.",
    );
  }
  const notOfferedBecause = whyNotOffered(item.content, answer);
  if (notOfferedBecause !== undefined) {
    return refuseAnswer("answerNotOffered", notOfferedBecause);
  }
  if (stream === undefined || stream.phase !== "open") {
    return refuseAnswer("noTurnWaiting", "No Turn waits on the Harness Request.");
  }
  const ofTask = taskOfSubagent(stream, item.subagent);
  const waits =
    ofTask === undefined
      ? turnRuns(stream) && stream.turn.started.id === item.turnId && !stream.turn.stopping
      : ofTask.holder.id === item.turnId && stream.tasks.has(ofTask.task);
  return waits
    ? Effect.succeed(stream)
    : refuseAnswer("noTurnWaiting", "No Turn waits on the Harness Request.");
};

// Until the Harness takes an approved plan's mode, the running Turn's mode is not known, unless it
// is the mode the Turn ran in: a Claude Code that does not take it asks at least as much (#46). A
// subagent's plan is of the Turn that started its Background Task, not of the running one (#94).
const approvesInAnotherMode = (
  found: Option.Option<SessionItem>,
  answer: RequestAnswer,
  permissionMode: PermissionMode,
  stream: StreamState,
): boolean =>
  answer._tag === "Approve" &&
  Option.isSome(found) &&
  found.value.content._tag === "HarnessRequest" &&
  found.value.content.request._tag === "PlanApproval" &&
  found.value.turnId === stream.turn.started.id &&
  stream.turn.started.permissionMode() !== permissionMode;

const handAnswer = Effect.fnUntraced(function* (
  state: SendingState,
  { answer, itemId, sessionId }: Answer,
) {
  const here = yield* sessionHere(state, sessionId);
  const setTo = Option.isSome(here) ? yield* settledSettings(state, sessionId) : Option.none();
  if (Option.isNone(setTo)) {
    return yield* refuseAnswer("sessionNotFound", "The Host has no such Session.");
  }
  const found = yield* state.records.item(sessionId, itemId);
  const stream = yield* waitingStream(
    Option.getOrUndefined(found),
    state.streams.get(sessionId),
    answer,
  );
  const { permissionMode } = setTo.value;
  // An answer taken reaches the Harness, also when its Client goes away meanwhile (#94).
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      stream.answered.add(itemId);
      if (approvesInAnotherMode(found, answer, permissionMode, stream)) {
        yield* stream.turn.started.runsIn(null);
      }
      yield* Queue.offer(stream.inputs, {
        _tag: "AnswerRequest",
        request: itemId,
        answer: tidiedAnswer(answer),
        permissionMode,
      });
    }),
  );
});

/**
 * Hands the answer to the stream whose Turn waits on the Harness Request, with words that say
 * nothing taken as no words, and with the Permission Mode the Session is set to at that moment.
 */
export const takeAnswer = (state: SendingState, given: Answer) =>
  state.taking.withPermit(handAnswer(state, given));

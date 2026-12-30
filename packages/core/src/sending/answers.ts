import { Effect, Option, Queue } from "effect";

import type { KeepReceipt } from "../receipts.ts";
import { Deny, KeepPlanning, takesKindOf } from "../shapes.ts";
import type {
  AnswerRefused,
  AskedQuestion,
  HarnessRequest,
  PermissionMode,
  QuestionAnswer,
  RequestAnswer,
  SessionItem,
} from "../shapes.ts";
import { isPlanApproval } from "../turn-items.ts";
import { answerRequest } from "./client-requests.ts";
import type { Answer } from "./client-requests.ts";
import { refuseAnswer } from "./refusals.ts";
import { turnRuns } from "./stream-state.ts";
import { taskOfSubagent } from "./stream-tasks.ts";
import type { StreamState } from "./stream-state.ts";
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

const refuseNotOpen = refuseAnswer(
  "requestNotOpen",
  "The Harness Request is no longer open, so it takes no answer.",
);

const waitingStream = (
  item: SessionItem | undefined,
  stream: StreamState | undefined,
  answer: RequestAnswer,
): Effect.Effect<StreamState, AnswerRefused> => {
  if (item?.content._tag !== "HarnessRequest") {
    return refuseAnswer("requestNotFound", "The Session holds no such Harness Request.");
  }
  if (item.closing !== null || stream?.answered.has(item.id) === true) {
    return refuseNotOpen;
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
    !stream.turn.stopping &&
    (ofTask === undefined
      ? turnRuns(stream) && stream.turn.started.id === item.turnId
      : ofTask.holder.id === item.turnId && stream.tasks.has(ofTask.task));
  return waits
    ? Effect.succeed(stream)
    : refuseAnswer("noTurnWaiting", "No Turn waits on the Harness Request.");
};

// Until the Harness takes an approved plan's mode, the running Turn's mode is not known, unless it
// is the mode the Turn ran in: a Claude Code that does not take it asks at least as much (#46). A
// subagent's plan too, as its mode is the process's (#94).
const approvesInAnotherMode = (
  found: Option.Option<SessionItem>,
  answer: RequestAnswer,
  permissionMode: PermissionMode,
  stream: StreamState,
): boolean =>
  answer._tag === "Approve" &&
  Option.isSome(found) &&
  isPlanApproval(found.value.content) &&
  turnRuns(stream) &&
  stream.turn.started.permissionMode() !== permissionMode;

const handAnswer = Effect.fnUntraced(function* (
  state: SendingState,
  given: Answer,
  keep: KeepReceipt<void>,
) {
  const { answer, itemId, sessionId } = given;
  const here = yield* sessionHere(state, sessionId);
  const setTo = Option.isSome(here) ? yield* state.settings.settledNow(sessionId) : Option.none();
  if (Option.isNone(setTo)) {
    return yield* refuseAnswer("sessionNotFound", "The Host has no such Session.");
  }
  if (yield* state.receipts.equalAccepted(answerRequest(given, () => state.hostStops))) {
    return yield* keep();
  }
  const found = yield* state.records.item(sessionId, itemId);
  const stream = yield* waitingStream(
    Option.getOrUndefined(found),
    state.streams.get(sessionId),
    answer,
  );
  const { permissionMode } = setTo.value.settings;
  // An answer taken reaches the Harness, also when its Client goes away meanwhile (#94).
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (!(yield* state.records.whileOpen(sessionId, itemId, keep()))) {
        return yield* refuseNotOpen;
      }
      stream.answered.add(itemId);
      if (approvesInAnotherMode(found, answer, permissionMode, stream)) {
        stream.turn.pendingModeRequest = itemId;
        yield* stream.turn.started.runsIn(null);
      }
      yield* Queue.offer(stream.inputs, {
        _tag: "AnswerRequest",
        request: itemId,
        answer,
        permissionMode,
      });
    }),
  );
});

/**
 * Hands the answer to the stream whose Turn waits on the Harness Request, with words that say
 * nothing taken as no words, and with the Permission Mode the Session is set to at that moment. An
 * answer equal to the one the Harness Request was given is taken as given, and not handed again.
 */
export const takeAnswer = (state: SendingState, asked: Answer) => {
  const given = { ...asked, answer: tidiedAnswer(asked.answer) };
  return state.receipts.once(
    answerRequest(given, () => state.hostStops),
    (keep) => state.taking.withPermit(handAnswer(state, given, keep)),
  );
};

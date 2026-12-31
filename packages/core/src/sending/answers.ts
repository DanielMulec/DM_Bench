import { Effect, Option, Queue, Schema } from "effect";

import { owedPieces } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work.ts";
import type { KeepReceipt } from "../receipts.ts";
import type { ItemWrite, SavedBeside } from "../session-records/changes.ts";
import {
  answeredRequest,
  Deny,
  HarnessRequest,
  KeepPlanning,
  PermissionMode,
  RequestAnswer,
  SessionItemId,
  takesKindOf,
} from "../shapes.ts";
import type { AnswerRefused, AskedQuestion, QuestionAnswer, SessionItem } from "../shapes.ts";
import { answerRequest } from "./client-requests.ts";
import type { Answer } from "./client-requests.ts";
import { refuseAnswer } from "./refusals.ts";
import { turnRuns } from "./stream-state.ts";
import { taskOfSubagent } from "./stream-tasks.ts";
import type { AnsweredRequest, StreamState } from "./stream-state.ts";
import { tellUnconfirmed } from "./unconfirmed-answers.ts";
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

const checkItIsWaitedFor = (
  item: SessionItem | undefined,
  stream: StreamState | undefined,
  answer: RequestAnswer,
): Effect.Effect<void, AnswerRefused> => {
  if (item?.content._tag !== "HarnessRequest") {
    return refuseAnswer("requestNotFound", "The Session holds no such Harness Request.");
  }
  if (item.closing !== null) {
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
    ? Effect.void
    : refuseAnswer("noTurnWaiting", "No Turn waits on the Harness Request.");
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

const sameAnswer = Schema.toEquivalence(RequestAnswer);

const givenBefore = (item: SessionItem | undefined): RequestAnswer | null =>
  item?.content._tag === "HarnessRequest" ? item.content.request.answer : null;

const withTheAnswer = (item: ItemWrite, answer: RequestAnswer): ItemWrite =>
  item.content._tag === "HarnessRequest"
    ? {
        ...item,
        closing: "completed",
        content: new HarnessRequest({ request: answeredRequest(item.content.request, answer) }),
      }
    : item;

const answeredIn = (
  stream: StreamState,
  itemId: SessionItemId,
  answer: RequestAnswer,
): AnsweredRequest | undefined => {
  const ofTasks = [...stream.subagents.values()].map(({ holder }) => holder);
  for (const holder of [stream.turn.started, ...ofTasks]) {
    const open = holder.openRequest(itemId);
    if (open !== undefined) {
      return { answered: withTheAnswer(open, answer), holder };
    }
  }
  return undefined;
};

const answers = owedPieces(
  "answerRequest",
  Schema.Struct({
    request: SessionItemId,
    answer: RequestAnswer,
    permissionMode: PermissionMode,
  }),
);

const saveAnswer = Effect.fnUntraced(function* (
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
        : Effect.as(checkItIsWaitedFor(item, stream, answer), true);
    },
  );
  const answered = stream === undefined ? undefined : answeredIn(stream, itemId, answer);
  if (stream === undefined || answered === undefined) {
    return yield* state.records.inOneStep(
      Effect.flatMap(admits, (isNew) => (isNew ? refuseNotOpen : keep())),
    );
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
  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (!(yield* stream.turn.started.saveAnswer({ ...answered, losesItsMode }, beside))) {
        return;
      }
      stream.unconfirmed.set(itemId, answered);
      if (losesItsMode) {
        stream.turn.pendingModeRequest = itemId;
      }
      yield* state.owedWork.wake(sessionId);
    }),
  );
});

/**
 * Saves the answer of the Harness Request on which a Turn waits, with words that say nothing taken as
 * no words, and owes it to the Harness, with the Permission Mode the Session is set to at that moment.
 * An answer equal to the one the request was given is taken as given, and not handed again.
 */
export const takeAnswer = (state: SendingState, asked: Answer) =>
  state.receipts.once(
    answerRequest(asked, () => state.hostStops),
    (keep) =>
      state.taking.withPermit(
        saveAnswer(state, { ...asked, answer: tidiedAnswer(asked.answer) }, keep),
      ),
  );

/**
 * Handing the Harness an answer, once: to the stream on which it was given, and to no later one. A
 * stream that takes it no more leaves it unconfirmed.
 */
export const handingAnswers = (state: SendingState): OwedWorkKind =>
  answers.kind({
    atHostStart: "cancelled",
    carryOut: (sessionId, { answer, permissionMode, request }) =>
      state.taking.withPermit(
        Effect.suspend(() => {
          const stream = state.streams.get(sessionId);
          if (stream === undefined || !stream.unconfirmed.has(request)) {
            return Effect.void;
          }
          return stream.phase === "ended" || stream.turn.stopping
            ? tellUnconfirmed(stream, request, state.hostStops)
            : Effect.asVoid(
                Queue.offer(stream.inputs, {
                  _tag: "AnswerRequest",
                  request,
                  answer,
                  permissionMode,
                }),
              );
        }),
      ),
  });

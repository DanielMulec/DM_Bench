import { Effect, Option } from "effect";
import { randomUUID } from "node:crypto";

import type { SlotFilling } from "../harness-slot.ts";
import type { KeepReceipt } from "../receipts.ts";
import type { ItemWrite } from "../session-records/changes.ts";
import { SessionItemId } from "../shapes.ts";
import type {
  AnswerRefused,
  QuestionAnswer,
  QuestionAnswers,
  SessionId,
  SessionSettings,
} from "../shapes.ts";
import { text } from "../texts.ts";
import {
  isBeingStopped,
  queueMessage,
  sendIntoRunningTurn,
  startsItsOwnTurn,
} from "./admission.ts";
import { windowAccess } from "./message.ts";
import { answeredItem } from "./answered-item.ts";
import { waitsForTheUser } from "./left-questions.ts";
import type { LeftQuestion } from "./left-questions.ts";
import type { Message } from "./message.ts";
import { nextTurnOf } from "./next-turn.ts";
import type { Asked, ToAsk } from "./next-turn.ts";
import { refuseAnswerForNow } from "./refusals.ts";
import { startTurnFor } from "./starting.ts";
import type { SendingState } from "./state.ts";

interface AnsweredQuestion extends LeftQuestion {
  readonly sessionId: SessionId;
  /** One the request offers. */
  readonly answer: QuestionAnswers;
  readonly folder: string;
  readonly setTo: SessionSettings;
  readonly hostAnswered: Message["answered"];
}

const wordsOf = (answer: QuestionAnswer): string =>
  answer._tag === "OwnAnswer" ? answer.text.trim() : answer.labels.join(", ");

const messageOf = ({ answer, request }: Pick<AnsweredQuestion, "answer" | "request">): string => {
  const pairs = request.questions.flatMap((question, index) => {
    const given = answer.answers[index];
    return given === undefined
      ? []
      : [text("session.lateAnswer.pair", { question: question.text, answer: wordsOf(given) })];
  });
  const opening = text(pairs.length > 1 ? "session.lateAnswer.several" : "session.lateAnswer");
  return [opening, ...pairs].join("\n\n");
};

const sendIntoRunningTurnOrSayWhereItGoes = Effect.fnUntraced(function* (
  state: SendingState,
  harness: SlotFilling,
  message: Message,
  question: ItemWrite,
  keep: Effect.Effect<void>,
) {
  const { sessionId } = message;
  if (Option.isSome(yield* state.records.openTurnOf(sessionId))) {
    // T3 Code's answer passes the hold of an older message, not a Stop of the Turn it waits for (#109).
    if (isBeingStopped(state, sessionId)) {
      return "queuedBehindTheHold";
    }
    if (startsItsOwnTurn(harness, message.text)) {
      return "queuedPastTheHold";
    }
    const taking = yield* sendIntoRunningTurn(state, message, [], keep, {
      answers: question,
    }).pipe(Effect.catchTag("SendRefused", () => Effect.succeed({ _tag: "refused" } as const)));
    if (taking._tag !== "turnEnded") {
      return taking._tag === "saved" ? "saved" : "queuedPastTheHold";
    }
  }
  const { theHarnessWaits } = yield* waitsForTheUser(state, sessionId);
  return theHarnessWaits ? "queuedPastTheHold" : "startsATurn";
});

/**
 * Saves the answer of a question a restart left open, in one step with the message of the user's that
 * takes it to the Harness, and releases no held queue. It answers what the open stream is to be asked
 * before, if anything. Run under the permit of `taking`.
 */
export const answerAsMessage = Effect.fnUntraced(function* (
  state: SendingState,
  answered: AnsweredQuestion,
  asked: Asked | undefined,
  keep: KeepReceipt<void>,
): Effect.fn.Return<ToAsk | undefined, AnswerRefused> {
  if (state.hostStops) {
    return yield* refuseAnswerForNow("The Host is stopping; it takes no answer.");
  }
  if (Option.isNone(state.slot)) {
    return yield* refuseAnswerForNow(
      "No Harness Adapter is registered, so no Harness can take the answer.",
    );
  }
  const harness = state.slot.value;
  const { answer, folder, hostAnswered, item, request, sessionId, setTo } = answered;
  const question = answeredItem(item, request, answer);
  const message: Message = {
    sessionId,
    itemId: SessionItemId.make(randomUUID()),
    text: messageOf(answered),
    sentBy: windowAccess,
    queuedAs: null,
    answered: hostAnswered,
  };
  const queued = (skipsHold: boolean) =>
    queueMessage(state, message, [], keep, { question, skipsHold }).pipe(
      Effect.orDie,
      Effect.as(undefined),
    );
  const goes = yield* sendIntoRunningTurnOrSayWhereItGoes(
    state,
    harness,
    message,
    question,
    keep(),
  );
  if (goes === "saved") {
    return undefined;
  }
  if (goes !== "startsATurn") {
    return yield* queued(goes === "queuedPastTheHold");
  }
  const next = yield* nextTurnOf(state, sessionId, setTo, asked);
  switch (next._tag) {
    case "ask":
      return next.toAsk;
    case "wouldEndTasks":
      return yield* queued(false);
    case "take":
    case "new":
      yield* startTurnFor(
        state,
        { message, images: [], harness, folder, setTo, queue: [], answers: question },
        next._tag === "take" ? next.stream : undefined,
        keep(),
      ).pipe(Effect.orDie);
      return undefined;
  }
}, Effect.uninterruptible);

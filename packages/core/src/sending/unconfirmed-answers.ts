import { Effect, Schema } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import { AnswerUnconfirmed, Deny, KeepPlanning, RequestAnswer, SessionItemId } from "../shapes.ts";
import type { AnsweredRequest, StreamState } from "./stream-state.ts";

const withoutEmptyWords = (words: string | null): string | null =>
  words !== null && words.trim().length === 0 ? null : words;

export const tidiedAnswer = (answer: RequestAnswer): RequestAnswer => {
  switch (answer._tag) {
    case "Deny":
      return new Deny({ words: withoutEmptyWords(answer.words) });
    case "KeepPlanning":
      return new KeepPlanning({ words: withoutEmptyWords(answer.words) });
    default:
      return answer;
  }
};

const equalAnswers = Schema.toEquivalence(RequestAnswer);

export const sameAnswer = (one: RequestAnswer, other: RequestAnswer): boolean =>
  equalAnswers(tidiedAnswer(one), tidiedAnswer(other));

export const contradicts = (
  { closing, content }: ItemReported,
  given: RequestAnswer | null,
): boolean => {
  if (closing === null || given === null || content._tag !== "HarnessRequest") {
    return false;
  }
  const { answer } = content.request;
  return answer === null || !sameAnswer(answer, given);
};

const unconfirmedIdOf = (request: SessionItemId): SessionItemId =>
  SessionItemId.make(`${request}-unconfirmed`);

// The answer stays and the request stays closed, as in both apps; Orca hands it over once and then
// writes a line (#102).
export const tellUnconfirmed = (
  stream: Pick<StreamState, "unconfirmed">,
  request: SessionItemId,
  hostStops: boolean,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const given = stream.unconfirmed.get(request);
    stream.unconfirmed.delete(request);
    return given === undefined || hostStops
      ? Effect.void
      : given.holder.take({
          _tag: "ItemReported",
          id: unconfirmedIdOf(request),
          rawId: null,
          subagent: given.answered.subagent,
          content: new AnswerUnconfirmed({ request }),
          closing: "completed",
        });
  });

export const tellEachUnconfirmed = (
  stream: Pick<StreamState, "unconfirmed">,
  is: (given: AnsweredRequest) => boolean,
  hostStops: boolean,
): Effect.Effect<void> =>
  Effect.forEach(
    [...stream.unconfirmed].filter(([, given]) => is(given)),
    ([request]) => tellUnconfirmed(stream, request, hostStops),
    { discard: true },
  );

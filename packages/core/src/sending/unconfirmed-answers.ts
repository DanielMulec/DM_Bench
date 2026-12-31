import { Effect, Schema } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import { AnswerUnconfirmed, Deny, KeepPlanning, RequestAnswer, SessionItemId } from "../shapes.ts";
import type { AnsweredRequest, StreamState } from "./stream-state.ts";

const withoutEmptyWords = (words: string | null): string | null =>
  words !== null && words.trim().length === 0 ? null : words;

/** The answer with words that say nothing taken as no words. */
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

/** Whether two answers are the same once tidied. */
export const sameAnswer = (one: RequestAnswer, other: RequestAnswer): boolean =>
  equalAnswers(tidiedAnswer(one), tidiedAnswer(other));

/** Whether the report closes its Harness Request with another answer than the user gave, or none. */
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
/**
 * Saves into the Turn that holds the Harness Request, once, that the Harness did not confirm the
 * answer, unless the Host stops, which cuts what waited for it. Run under the permit of `taking`.
 */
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

/** As `tellUnconfirmed`, of every answer still waited for that `is` tells, as what asked for it is over. */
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

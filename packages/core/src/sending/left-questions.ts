import { Effect, Option } from "effect";

import type { ItemWrite } from "../session-records/changes.ts";
import type { Question, SessionId, SessionItem } from "../shapes.ts";
import type { SendingState } from "./state.ts";
import { openRequestOn } from "./stream-state.ts";

export interface LeftQuestion {
  readonly item: ItemWrite;
  readonly request: Question;
}

const asLeftQuestion = ({
  closing,
  content,
  id,
  rawId,
  subagent,
  turnId,
}: SessionItem): ReadonlyArray<LeftQuestion> =>
  content._tag === "HarnessRequest" && content.request._tag === "Question"
    ? [{ item: { closing, content, id, rawId, subagent, turnId }, request: content.request }]
    : [];

export const questionsLeftOpen = (
  { records, streams }: Pick<SendingState, "records" | "streams">,
  sessionId: SessionId,
) =>
  Effect.map(records.openQuestionsOfEndedTurns(sessionId), (questions) => {
    const stream = streams.get(sessionId);
    return questions
      .filter(({ id }) => stream === undefined || openRequestOn(stream, id) === undefined)
      .flatMap(asLeftQuestion);
  });

export const waitsForTheUser = Effect.fnUntraced(function* (
  state: Pick<SendingState, "records" | "streams">,
  sessionId: SessionId,
) {
  const recoveredQuestions = (yield* questionsLeftOpen(state, sessionId)).map(
    ({ item }) => item.id,
  );
  const request = yield* state.records.openRequestOf(sessionId, recoveredQuestions);
  return { recoveredQuestions, theHarnessWaits: Option.isSome(request) };
});

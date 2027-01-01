import type { SessionItem } from "@dm-bench/core/shapes";

const isAnswerText = ({ content }: SessionItem): boolean => content._tag === "AnswerText";

export const isBlankText = ({ content }: SessionItem): boolean =>
  content._tag === "AnswerText" && content.text.trim() === "";

const asksTheUser = ({ content }: SessionItem): boolean =>
  content._tag === "HarnessRequest" && content.request._tag !== "Permission";

const standsBesideTheAnswer = (item: SessionItem): boolean =>
  item.subagent !== null ||
  item.content._tag === "BackgroundTask" ||
  item.content._tag === "Thinking" ||
  item.content._tag === "AnswerUnconfirmed";

export const answerOf = (items: ReadonlyArray<SessionItem>): ReadonlyArray<SessionItem> => {
  const ofTheMainAgent = items.filter((item) => !standsBesideTheAnswer(item));
  const lastWithTheUser = ofTheMainAgent.findLastIndex(
    (item) => item.content._tag === "UserMessage" || asksTheUser(item),
  );
  const sinceThen = ofTheMainAgent.slice(lastWithTheUser + 1);
  const upToTheLastText = sinceThen.slice(0, sinceThen.findLastIndex(isAnswerText) + 1);
  const lastWork = upToTheLastText.findLastIndex((item) => !isAnswerText(item));
  return upToTheLastText.slice(lastWork + 1);
};

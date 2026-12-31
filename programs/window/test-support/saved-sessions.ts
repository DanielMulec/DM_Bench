import type { SessionItem, Turn } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { DateTime } from "effect";

import type { SavedSession } from "./asking-the-host.ts";

export const answerOf = (items: ReadonlyArray<SessionItem>) =>
  items.find((item) => item.content._tag === "AnswerText");

export const turnEnded = (saved: { readonly turns: ReadonlyArray<{ readonly end: unknown }> }) =>
  saved.turns.some((turn) => turn.end !== null);

export const answerArriving = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  answerOf(saved.items)?.closing === null;

export const userMessagesIn = (saved: { readonly items: ReadonlyArray<SessionItem> } | undefined) =>
  (saved?.items ?? []).filter((item) => item.content._tag === "UserMessage");

export const allTurnsEnded = (saved: {
  readonly turns: ReadonlyArray<{ readonly end: unknown }>;
}) => saved.turns.length > 0 && saved.turns.every((turn) => turn.end !== null);

export const toolCallIn = (items: ReadonlyArray<SessionItem>, tool: string) =>
  items.find((item) => item.content._tag === "ToolCall" && item.content.tool === tool);

export const itsCommandRuns = ({ items, turns }: Pick<SavedSession, "items" | "turns">) =>
  turns.length === 1 && turns[0]?.end === null && toolCallIn(items, "Bash")?.closing === null;

export const workedDurationOf = (turn: Turn | undefined) => {
  const millis =
    turn?.end === null || turn === undefined
      ? 0
      : DateTime.toEpochMillis(turn.end.at) - DateTime.toEpochMillis(turn.startedAt);
  return text("duration.seconds", { seconds: String(Math.round(millis / 1000)) });
};

export const workedLineFor = (saved: { readonly turns: ReadonlyArray<Turn> }) =>
  text("session.workedFor", { duration: workedDurationOf(saved.turns[0]) });

export const requestsIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.filter((item) => item.content._tag === "HarnessRequest");

export const requestWaiting = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  requestsIn(saved).some((item) => item.closing === null);

export const toolRunning = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.some((item) => item.content._tag === "ToolCall" && item.closing === null);

export const turnRunsAtItsToolCall = (saved: SavedSession) =>
  saved.turns.some((turn) => turn.end === null) &&
  saved.items.some((item) => item.content._tag === "ToolCall");

export const openTasksIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.filter((item) => item.content._tag === "BackgroundTask" && item.closing === null);

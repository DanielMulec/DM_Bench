import { modelOption } from "@dm-bench/core/shapes";
import type { SessionItem } from "@dm-bench/core/shapes";

import { heldOf } from "../held.ts";
import type { Entry } from "../../src/recordings.ts";
import type { JourneyResult } from "../journey-types.ts";

export type Check = readonly [description: string, passed: boolean];

const numberOf = (update: JourneyResult["updates"][number]): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

export const textOf = (item: SessionItem | undefined): string =>
  item?.content._tag === "AnswerText" ? item.content.text : "";

export const streamChecks = (result: Pick<JourneyResult, "updates">): ReadonlyArray<Check> => {
  const numbers = result.updates.map(numberOf);
  return [
    ["the stream starts with the whole Session", result.updates[0]?._tag === "WholeSession"],
    [
      "each saved change is numbered one more than the one before",
      numbers.every((number, index) => index === 0 || number === (numbers[index - 1] ?? 0) + 1),
    ],
  ];
};

export const processChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  [
    "Claude Code gave its start-up answer, with Models, and its process for it ended",
    result.declaredAtStart?.declared.options.some(({ id }) => id === modelOption) === true &&
      result.leftAfterStartUp.length === 0,
  ],
  ["a Claude Code process ran while the answer streamed", result.runningDuringTurn.length > 0],
  ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
];

export const completedTurn = (
  result: JourneyResult,
  description = "the Turn ended as completed",
): Check => {
  const turns = [...heldOf(result.updates).turns.values()];
  return [
    description,
    turns.length === 1 && turns.every((turn) => turn.end?.reason === "completed"),
  ];
};

/** The calls with arguments a recording noted, a mode set or a task's stop; an interrupt has none. */
export const structuredCallsOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" ? [entry.call] : [],
  );

import { modelOption } from "@dm-bench/core/shapes";
import type { SessionItem, Turn } from "@dm-bench/core/shapes";

import { heldOf } from "../held.ts";
import type { Entry } from "../../src/recordings.ts";
import { cheapestModel } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { isSameProcess, turnProcessesAmong } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";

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

type TurnWithUsage = Pick<Turn, "end" | "usage">;

const modelsOf = ({ usage }: TurnWithUsage): ReadonlyArray<string> => usage?.models ?? [];

/**
 * Whether the Turns' usage names Models of the cheapest kind alone, one at least in each completed
 * Turn. A Turn that was stopped or cut may have none.
 */
export const ranOnTheCheapestModel = (turns: ReadonlyArray<TurnWithUsage>): boolean =>
  turns.some(({ end }) => end?.reason === "completed") &&
  turns.every((turn) => modelsOf(turn).length > 0 || turn.end?.reason !== "completed") &&
  turns.flatMap(modelsOf).every((model) => model.includes(cheapestModel));

export const cheapestModelCheck = (result: Pick<JourneyResult, "updates">): Check => {
  const turns = [...heldOf(result.updates).turns.values()];
  const named = turns.map((turn) => modelsOf(turn).join(", ") || "none").join("; ");
  return [
    `the usage of every completed Turn names a ${cheapestModel} Model, and no Turn's another kind (${named})`,
    ranOnTheCheapestModel(turns),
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

/**
 * That one Claude Code process ran after the first Turn, and that the second was answered by the
 * `same` one or by `another`; and that none was left after the Host stopped.
 */
export const turnProcessChecks = (
  afterTheFirst: ReadonlyArray<ProcessIdentity>,
  result: Pick<JourneyResult, "runningDuringTurn" | "leftAfterStop">,
  answeredBy: "same" | "another",
): ReadonlyArray<Check> => {
  const first = turnProcessesAmong(afterTheFirst);
  const second = turnProcessesAmong(result.runningDuringTurn);
  return [
    [
      answeredBy === "same"
        ? "one Claude Code process ran after the first Turn, and the same process answered the second"
        : "one Claude Code process ran after the first Turn, and a process of another id answered the second",
      first.length === 1 &&
        second.length === 1 &&
        (answeredBy === "same") === isSameProcess(second[0], first[0]),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

/** The calls with arguments a recording noted; an interrupt has none. */
export const structuredCallsOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" ? [entry.call] : [],
  );

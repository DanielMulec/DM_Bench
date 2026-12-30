import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";

import { cheapestModel } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { cheapestModelCheck, completedTurn, processChecks, streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

export const picks = { [modelOption]: cheapestModel, [thinkingLevelOption]: "low" };

export const pickChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  [
    "Claude Code declared the picked Model and thinking level",
    Object.entries(picks).every(
      ([option, picked]) =>
        result.declaredAtStart?.declared.options.some(
          ({ id, values }) => id === option && values.some((value) => value.id === picked),
        ) === true,
    ),
  ],
  completedTurn(result),
  cheapestModelCheck(result),
  ...processChecks(result),
];

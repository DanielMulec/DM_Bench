import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";

import { cheapestModel } from "../journey.ts";
import { heldOf } from "../journey-steps.ts";
import type { JourneyResult } from "../journey-types.ts";
import { completedTurn, processChecks, streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

export const picks = { [modelOption]: cheapestModel, [thinkingLevelOption]: "low" };

export const pickChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const turns = [...heldOf(result.updates).turns.values()];
  const models = turns.flatMap((turn) => turn.usage?.models ?? []);
  return [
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
    [
      `the Turn's usage names a ${cheapestModel} Model and no other kind`,
      models.some((model) => model.includes(cheapestModel)) &&
        models.every((model) => model.includes(cheapestModel)),
    ],
    ...processChecks(result),
  ];
};

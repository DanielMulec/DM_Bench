import { modelOption } from "@dm-bench/core/shapes";
import type { SettingsOfSession } from "@dm-bench/core/shapes";

import { addedSkill, slashCommandNamesIn } from "../skill-added-journey.ts";
import type { SkillAdded } from "../skill-added-journey.ts";
import type { Check } from "./check.ts";

export const skillAddedHeading =
  "A skill added to the folder while no Claude Code runs, the menu opened at once and after five minutes:";

const modelsIn = (settings: SettingsOfSession | undefined): string =>
  (settings?.declared.options ?? [])
    .flatMap(({ id, values }) => (id === modelOption ? values : []))
    .map(({ id }) => id)
    .join(", ");

export const skillAddedChecks = (seen: SkillAdded): ReadonlyArray<Check> => [
  [
    "Claude Code listed its Slash Commands at the start, without the skill, and its process ended",
    slashCommandNamesIn(seen.declaredAtStart).includes("compact") &&
      !slashCommandNamesIn(seen.declaredAtStart).includes(addedSkill) &&
      seen.leftAfterStartUp.length === 0,
  ],
  [
    "the menu opened at once asked nothing and listed no such skill",
    seen.askedBefore === 1 && !slashCommandNamesIn(seen.listedBefore).includes(addedSkill),
  ],
  [
    `the menu opened twice after five minutes asked Claude Code once, and the skill was listed (${seen.tookMillis} ms)`,
    seen.asked === 2 && slashCommandNamesIn(seen.listedAfter).includes(addedSkill),
  ],
  [
    "every Slash Command listed before is still listed",
    slashCommandNamesIn(seen.declaredAtStart).every((name) =>
      slashCommandNamesIn(seen.listedAfter).includes(name),
    ),
  ],
  [
    `the Models offered stayed as they were (${modelsIn(seen.listedAfter)})`,
    modelsIn(seen.declaredAtStart) !== "" &&
      modelsIn(seen.listedAfter) === modelsIn(seen.declaredAtStart),
  ],
  [
    "no Claude Code process is left after the asking, nor after the Host stopped",
    seen.leftAfterTheAsking.length === 0 && seen.leftAfterStop.length === 0,
  ],
];

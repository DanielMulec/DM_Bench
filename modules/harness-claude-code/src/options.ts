import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import type { DeclaredOptions, HarnessAnswer } from "@dm-bench/core/host";
import {
  HarnessOption,
  modelOption,
  OptionValue,
  thinkingLevelOption,
} from "@dm-bench/core/shapes";
import type { OptionPicks, PermissionMode } from "@dm-bench/core/shapes";

import type { StartUpAnswer } from "./agent-sdk.ts";
import { slashCommandsOf } from "./slash-commands.ts";

type Model = StartUpAnswer["models"][number];

export const modelClaudeCodePicksItself = "default";

export const effortLevels = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies ReadonlyArray<EffortLevel>;

const isEffortLevel = (level: string): level is EffortLevel =>
  effortLevels.some((known) => known === level);

const modeThatNeedsAutoMode: PermissionMode = "approveForMe";

const thinkingLevelsOf = (model: Model | undefined): ReadonlyArray<EffortLevel> =>
  (model?.supportedEffortLevels ?? []).filter(isEffortLevel);

export const harnessAnswerOf = (answer: StartUpAnswer): HarnessAnswer => {
  const models = answer.models.filter(({ value }) => value !== modelClaudeCodePicksItself);
  const onDefault = answer.models.find(({ value }) => value === modelClaudeCodePicksItself);
  return {
    slashCommands: slashCommandsOf(answer.commands ?? []),
    declare: (picks: OptionPicks): DeclaredOptions => {
      const picked = picks[modelOption];
      const model = models.find(({ value }) => value === picked) ?? onDefault;
      const levels = thinkingLevelsOf(model);
      return {
        options: [
          ...(models.length === 0
            ? []
            : [
                new HarnessOption({
                  id: modelOption,
                  name: null,
                  values: models.map(
                    ({ displayName, value }) => new OptionValue({ id: value, name: displayName }),
                  ),
                }),
              ]),
          ...(levels.length === 0
            ? []
            : [
                new HarnessOption({
                  id: thinkingLevelOption,
                  name: null,
                  values: levels.map((level) => new OptionValue({ id: level, name: level })),
                }),
              ]),
        ],
        unsupportedModes:
          model === undefined || model.supportsAutoMode === true ? [] : [modeThatNeedsAutoMode],
      };
    },
  };
};

// Named always, as T3 Code does: a query that resumes a conversation and names none runs the Model
// it ran last (#88).
export const pickedOptions = (
  picks: OptionPicks,
): { readonly model: string; readonly effort?: EffortLevel } => {
  const effort = picks[thinkingLevelOption];
  return {
    model: picks[modelOption] ?? modelClaudeCodePicksItself,
    ...(effort === undefined || !isEffortLevel(effort) ? null : { effort }),
  };
};

export const picksOf = (options: {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}): OptionPicks => ({
  ...(options.model === undefined || options.model === modelClaudeCodePicksItself
    ? null
    : { [modelOption]: options.model }),
  ...(options.effort === undefined ? null : { [thinkingLevelOption]: options.effort }),
});

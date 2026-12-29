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

/**
 * The Model Claude Code's start-up answer names "Default (recommended)", whose thinking levels and
 * auto mode a Session on Default is declared.
 */
export const modelClaudeCodePicksItself = "default";

/** The effort levels the Agent SDK takes, of which Claude Code declares a Model's thinking levels. */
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

/**
 * What Claude Code's start-up answer declares for a Session's picks. The thinking levels are the
 * picked Model's, or Default's when none is picked or the one picked is no longer offered; "Approve
 * for me" is not run by a Model that does not report that it can run auto mode.
 */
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

// Named always, as T3 Code does (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3038`):
// a query that resumes a conversation and names none runs the Model it ran last (#88).
/**
 * What a Turn hands Claude Code of the Session's picks: on Default, the Model Claude Code names
 * `default`, and no thinking level.
 */
export const pickedOptions = (
  picks: OptionPicks,
): { readonly model: string; readonly effort?: EffortLevel } => {
  const effort = picks[thinkingLevelOption];
  return {
    model: picks[modelOption] ?? modelClaudeCodePicksItself,
    ...(effort === undefined || !isEffortLevel(effort) ? null : { effort }),
  };
};

/** The picks under which a Turn hands Claude Code that Model and effort level. */
export const picksOf = (options: {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}): OptionPicks => ({
  ...(options.model === undefined || options.model === modelClaudeCodePicksItself
    ? null
    : { [modelOption]: options.model }),
  ...(options.effort === undefined ? null : { [thinkingLevelOption]: options.effort }),
});

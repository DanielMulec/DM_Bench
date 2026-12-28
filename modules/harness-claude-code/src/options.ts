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

const modelClaudeCodePicksItself = "default";

const effortLevelsTheAgentSdkTakes: ReadonlyArray<EffortLevel> = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const isEffortLevel = (level: string): level is EffortLevel =>
  effortLevelsTheAgentSdkTakes.some((known) => known === level);

const modeThatNeedsAutoMode: PermissionMode = "approveForMe";

const thinkingLevelsOf = (model: Model | undefined): ReadonlyArray<EffortLevel> =>
  (model?.supportedEffortLevels ?? []).filter(isEffortLevel);

/**
 * What Claude Code's start-up answer declares for a Session's picks: the Models in Claude
 * Code's order under its names, and the thinking levels of the Model picked, or of Claude
 * Code's own when none is picked or the one picked is no longer offered, which is Default; a
 * Model without thinking levels has no thinking level option. "Approve for me" is not run by a
 * Model that does not report that it can run auto mode. Beside them, the commands it takes in
 * the folder it started in, as Slash Commands.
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

/** What a Turn hands Claude Code of the Session's picks; for an option on Default, nothing. */
export const pickedOptions = (
  picks: OptionPicks,
): { readonly model?: string; readonly effort?: EffortLevel } => {
  const model = picks[modelOption];
  const effort = picks[thinkingLevelOption];
  return {
    ...(model === undefined ? null : { model }),
    ...(effort === undefined || !isEffortLevel(effort) ? null : { effort }),
  };
};

/** The picks under which a Turn hands Claude Code that Model and effort level. */
export const picksOf = (options: {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
}): OptionPicks => ({
  ...(options.model === undefined ? null : { [modelOption]: options.model }),
  ...(options.effort === undefined ? null : { [thinkingLevelOption]: options.effort }),
});

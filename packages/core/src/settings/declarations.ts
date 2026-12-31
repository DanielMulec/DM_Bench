import { Option } from "effect";

import type { HarnessAnswer } from "../harness-contract.ts";
import { HarnessDeclarations, PermissionMode, SessionSettings } from "../shapes.ts";
import type { OptionPicks, SlashCommand } from "../shapes.ts";

/**
 * What the Host keeps of what the Harness declared in one Working Folder: the newest answer a
 * Turn there brought, or one asked without a message before any Turn did. An asked answer that
 * comes later leaves the Slash Commands a Turn declared; they change when the Harness reports it.
 */
export interface KeptInFolder {
  readonly answer: Option.Option<HarnessAnswer>;
  readonly slashCommands: ReadonlyArray<SlashCommand>;
  readonly commandsByATurn: boolean;
}

export const nothingKept: KeptInFolder = {
  answer: Option.none(),
  slashCommands: [],
  commandsByATurn: false,
};

const settledPicks = (
  picks: OptionPicks,
  answer: HarnessAnswer,
): { readonly picks: OptionPicks; readonly declared: ReturnType<HarnessAnswer["declare"]> } => {
  let current = picks;
  for (;;) {
    const declared = answer.declare(current);
    const kept = Object.fromEntries(
      Object.entries(current).filter(([option, value]) =>
        declared.options.some(
          (offered) => offered.id === option && offered.values.some(({ id }) => id === value),
        ),
      ),
    );
    if (Object.keys(kept).length === Object.keys(current).length) {
      return { picks: current, declared };
    }
    current = kept;
  }
};

/**
 * What is declared with what the Harness declared in a Working Folder, as kept at one moment,
 * for any picks; with no answer kept, no Harness Option is declared.
 */
export interface Declarations {
  /** The Slash Commands the Harness takes in the folder, in its order. */
  readonly slashCommands: ReadonlyArray<SlashCommand>;
  /** Whether an answer of the Harness is kept, without which nothing is known of a pick. */
  readonly answerKept: boolean;
  /** What the Harness Adapter declares for these picks as they are. */
  readonly declaredFor: (picks: OptionPicks) => HarnessDeclarations;
  /**
   * The settings with each undeclared pick back on Default, settled again until nothing more falls
   * out, and a Permission Mode the Harness cannot run with them replaced by the first declared one
   * it can, from the one that asks the most; with no answer of the Harness kept, all stay as saved.
   */
  readonly settle: (settings: SessionSettings) => Settled;
}

interface Settled {
  readonly settings: SessionSettings;
  readonly declared: HarnessDeclarations;
}

const runnableMode = (mode: PermissionMode, declared: HarnessDeclarations): PermissionMode =>
  declared.unsupportedModes.includes(mode)
    ? (PermissionMode.literals.find(
        (fallback) =>
          declared.permissionModes.includes(fallback) &&
          !declared.unsupportedModes.includes(fallback),
      ) ?? mode)
    : mode;

export const declarationsOf = (
  fixed: Pick<HarnessDeclarations, "permissionModes" | "plan">,
  kept: KeptInFolder,
): Declarations => {
  const { slashCommands } = kept;
  if (Option.isNone(kept.answer)) {
    const declared = new HarnessDeclarations({ ...fixed, slashCommands });
    return {
      slashCommands,
      answerKept: false,
      declaredFor: () => declared,
      settle: (settings) => ({ settings, declared }),
    };
  }
  const answer = kept.answer.value;
  const declaredWith = (options: ReturnType<HarnessAnswer["declare"]>) =>
    new HarnessDeclarations({
      ...fixed,
      options: options.options,
      unsupportedModes: options.unsupportedModes,
      slashCommands,
    });
  return {
    slashCommands,
    answerKept: true,
    declaredFor: (picks) => declaredWith(answer.declare(picks)),
    settle: (settings) => {
      const settled = settledPicks(settings.picks, answer);
      const declared = declaredWith(settled.declared);
      return {
        settings: new SessionSettings({
          permissionMode: runnableMode(settings.permissionMode, declared),
          plan: settings.plan,
          picks: settled.picks,
        }),
        declared,
      };
    },
  };
};

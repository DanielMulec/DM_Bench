import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Option } from "effect";

import type { AgentQuery } from "./agent-sdk.ts";
import type { ReportedMode, SettableMode } from "./modes.ts";
import { pickedOptions } from "./options.ts";
import type { StartedQuery } from "./turn-query.ts";

/** How long Claude Code is given for each setting of a next Turn, and of an approved plan. */
export const settingsChangeLimit = Duration.seconds(5);

const setWithinTheLimit = <E>(
  started: Deferred.Deferred<StartedQuery>,
  call: (running: StartedQuery) => Effect.Effect<void, E>,
) => Deferred.await(started).pipe(Effect.flatMap(call), Effect.timeoutOption(settingsChangeLimit));

/**
 * How Claude Code took what was set before a next Turn's message; `words` is null for no answer
 * within `settingsChangeLimit`. `QueryClosed`: the query closed first, and no answer is Claude Code's.
 */
export type SettingsOfNextTurn =
  | { readonly _tag: "Taken" }
  | { readonly _tag: "NotTaken"; readonly words: string | null }
  | { readonly _tag: "QueryClosed" };

const taken: SettingsOfNextTurn = { _tag: "Taken" };

const unknownOnTheProcess = Symbol("unknownOnTheProcess");
type Known<A> = A | typeof unknownOnTheProcess;

interface RunsWith {
  readonly model: Known<string>;
  readonly effort: Known<EffortLevel | undefined>;
  /** Claude Code's mode, as it reported it or took it last. */
  readonly mode: Known<ReportedMode>;
}

/** One setting a next Turn sets on the running query before its message. */
type Setting =
  | { readonly field: "model"; readonly value: string }
  | { readonly field: "effort"; readonly value: EffortLevel }
  | { readonly field: "mode"; readonly value: SettableMode };

const callOf = (setting: Setting) => (running: StartedQuery) => {
  switch (setting.field) {
    case "model":
      return running.setModel(setting.value);
    case "effort":
      return running.applyFlagSettings({ effortLevel: setting.value });
    case "mode":
      return running.setPermissionMode(setting.value);
  }
};

const fieldNames: Record<Setting["field"], string> = {
  model: "Model",
  effort: "effort level",
  mode: "mode",
};

/**
 * What a stream's Claude Code process runs with, for the Turns after its first. A setting is unknown
 * while its call is in flight and after no answer in time; a refusal puts back what was known.
 */
export class RunningProcess {
  /** Claude Code's query, once it has begun its Harness Conversation. */
  readonly started = Deferred.makeUnsafe<StartedQuery>();
  #query: AgentQuery | null = null;
  readonly #startedWithModel: string;
  #runsWith: RunsWith;
  #tasksRun: () => boolean = () => false;
  #approvingMode = 0;
  #approvedModeUnsettled = false;

  /** `picks` and `mode` are those of the Turn that starts the process. */
  constructor(picks: OptionPicks, mode: ReportedMode) {
    const startedWith = pickedOptions(picks);
    this.#startedWithModel = startedWith.model;
    this.#runsWith = { model: startedWith.model, effort: startedWith.effort, mode };
  }

  /** Notes Claude Code's query as the Agent SDK started it, before it began its conversation. */
  opened(query: AgentQuery): void {
    this.#query = query;
  }

  /** Reads from `tasksRun` whether a Background Task runs on the process. */
  watchTasks(tasksRun: () => boolean): void {
    this.#tasksRun = tasksRun;
  }

  runsTasks(): boolean {
    return this.#tasksRun();
  }

  /** Notes the mode Claude Code says it is in, as a turn starts and when it changes. */
  modeSeen(mode: ReportedMode): void {
    this.#runsWith = { ...this.#runsWith, mode };
  }

  // A thinking level set back to Default, or another Model on a program replaced on disk while no
  // Background Task runs, needs a new process, as in T3 Code (#90,
  // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2715-2725`, `:16382-16393`).
  /**
   * Whether the process takes a next Turn with `picks`, its Permission Mode aside. A Model set back to
   * Default is set on it, as T3 Code and Orca set every Model picked (#88, `ClaudeAdapter.ts:16177-16178`,
   * `references/orca/src/main/claude/structured/launch/claude-structured-options.ts:41`).
   */
  takesNextTurn(picks: OptionPicks): Effect.Effect<boolean> {
    return Effect.suspend(() => {
      if (this.#approvingMode > 0 || this.#approvedModeUnsettled) {
        return Effect.succeed(false);
      }
      const next = pickedOptions(picks);
      const runsWith = this.#runsWith;
      if (next.effort === undefined && runsWith.effort !== undefined) {
        return Effect.succeed(false);
      }
      const query = this.#query;
      if (next.model === this.#startedWithModel || this.#tasksRun() || query === null) {
        return Effect.succeed(true);
      }
      return Effect.map(query.programReplaced, (replaced) => !replaced || this.#tasksRun());
    });
  }

  // The Model, then the effort level, then the mode, as Orca sets them (#90,
  // `references/orca/src/main/claude/structured/launch/claude-structured-message-options.ts:51-146`).
  /**
   * Sets what a next Turn changed on the running query, each within `settingsChangeLimit`, while
   * `goOn` says so, until one is not taken; each is decided as its turn comes.
   */
  setForNextTurn(
    picks: OptionPicks,
    mode: SettableMode,
    goOn: () => boolean,
  ): Effect.Effect<SettingsOfNextTurn> {
    const { effort, model } = pickedOptions(picks);
    const steps: ReadonlyArray<() => Setting | null> = [
      () => (model === this.#runsWith.model ? null : { field: "model", value: model }),
      () =>
        effort === undefined || effort === this.#runsWith.effort
          ? null
          : { field: "effort", value: effort },
      () => (mode === this.#runsWith.mode ? null : { field: "mode", value: mode }),
    ];
    return steps.reduce<Effect.Effect<SettingsOfNextTurn>>(
      (before, step) =>
        Effect.filterOrElse(
          before,
          (answer) => answer._tag !== "Taken" || !goOn(),
          () => {
            const setting = step();
            return setting === null ? Effect.succeed(taken) : this.#set(setting);
          },
        ),
      Effect.succeed(taken),
    );
  }

  // After the limit, or on a refusal, an approved plan is allowed all the same, in the mode Claude
  // Code leaves its plan mode for, which asks at least as much as the Session's (#46).
  /**
   * Sets `mode` for an approved plan within `settingsChangeLimit`, and says whether Claude Code took
   * it. While it is in flight, the process's mode is unknown and it takes no next Turn; after no
   * answer in time, it takes none at all.
   */
  setApprovedMode(mode: SettableMode): Effect.Effect<boolean> {
    return Effect.suspend(() => {
      const before = this.#runsWith.mode;
      this.#approvingMode += 1;
      this.#note("mode", unknownOnTheProcess);
      return setWithinTheLimit(this.started, (running) => running.setPermissionMode(mode)).pipe(
        Effect.flatMap((set) => {
          if (Option.isNone(set)) {
            this.#approvedModeUnsettled = true;
            return Effect.as(
              Effect.logWarning("Claude Code did not set the mode for the approved plan in time."),
              false,
            );
          }
          this.#note("mode", mode);
          return Effect.succeed(true);
        }),
        Effect.catch((error) => {
          if (this.#runsWith.mode === unknownOnTheProcess) {
            this.#note("mode", before);
          }
          return Effect.as(
            Effect.logWarning(
              "Claude Code did not take the Permission Mode for the approved plan.",
              error.message,
            ),
            false,
          );
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#approvingMode -= 1;
          }),
        ),
      );
    });
  }

  #set(setting: Setting): Effect.Effect<SettingsOfNextTurn> {
    return Effect.suspend(() => {
      const before = this.#runsWith[setting.field];
      this.#note(setting.field, unknownOnTheProcess);
      return setWithinTheLimit(this.started, callOf(setting)).pipe(
        Effect.map((set): SettingsOfNextTurn =>
          Option.isSome(set) ? taken : { _tag: "NotTaken", words: null },
        ),
        Effect.catchTag("AgentQueryClosed", () =>
          Effect.succeed<SettingsOfNextTurn>({ _tag: "QueryClosed" }),
        ),
        Effect.catch((error) =>
          Effect.succeed<SettingsOfNextTurn>({ _tag: "NotTaken", words: error.message }),
        ),
        Effect.tap((answer) => {
          switch (answer._tag) {
            case "Taken":
              return Effect.sync(() => this.#note(setting.field, setting.value));
            case "QueryClosed":
              return Effect.logWarning(
                `Claude Code's query closed before it answered the ${fieldNames[setting.field]} of the next Turn.`,
              );
            case "NotTaken":
              if (answer.words === null) {
                this.#note(setting.field, unknownOnTheProcess);
              } else if (this.#runsWith[setting.field] === unknownOnTheProcess) {
                this.#note(setting.field, before);
              }
              return Effect.logWarning(
                `Claude Code did not take the ${fieldNames[setting.field]} of the next Turn.`,
                { words: answer.words },
              );
          }
        }),
      );
    });
  }

  #note(field: Setting["field"], value: RunsWith[Setting["field"]]): void {
    this.#runsWith = { ...this.#runsWith, [field]: value };
  }
}

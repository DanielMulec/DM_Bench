import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Option } from "effect";

import type { AgentQuery, AgentSdkFailed } from "./agent-sdk.ts";
import type { ReportedMode, SettableMode } from "./modes.ts";
import { pickedOptions } from "./options.ts";
import type { StartedQuery } from "./turn-query.ts";

/** How long Claude Code is given for each setting of a next Turn, and of an approved plan. */
export const settingsChangeLimit = Duration.seconds(5);

/** A call on the running query, within `settingsChangeLimit`. */
export const setWithinTheLimit = (
  started: Deferred.Deferred<StartedQuery>,
  call: (running: StartedQuery) => Effect.Effect<void, AgentSdkFailed>,
) => Deferred.await(started).pipe(Effect.flatMap(call), Effect.timeoutOption(settingsChangeLimit));

/**
 * How Claude Code took what was set before a next Turn's message is handed in; `words` is null
 * when it gave no answer within `settingsChangeLimit`. A Turn whose settings were not all taken
 * fails, and no message of it is handed in, as also once it was stopped while they were set.
 */
export type SettingsOfNextTurn =
  | { readonly _tag: "Taken" }
  | { readonly _tag: "NotTaken"; readonly words: string | null };

const taken: SettingsOfNextTurn = { _tag: "Taken" };

const unknownOnTheProcess = Symbol("unknownOnTheProcess");
type Known<A> = A | typeof unknownOnTheProcess;

interface OnTheProcess {
  readonly model: Known<string | undefined>;
  readonly effort: Known<EffortLevel | undefined>;
  /** Claude Code's mode, as it reported it or took it last. */
  readonly mode: Known<ReportedMode>;
}

type Field = keyof OnTheProcess;

/** One setting a next Turn sets on the running query before its message. */
interface Setting<F extends Field> {
  readonly field: F;
  readonly value: OnTheProcess[F];
  readonly call: (running: StartedQuery) => Effect.Effect<void, AgentSdkFailed>;
}

const fieldNames: Record<Field, string> = { model: "Model", effort: "effort level", mode: "mode" };

/**
 * What a stream's Claude Code process runs with, for the Turns after its first. A setting is unknown
 * while its call is in flight and after no answer in time; a refusal puts back what was known.
 */
export class RunningProcess {
  /** Claude Code's query, once it has begun its Harness Conversation. */
  readonly started = Deferred.makeUnsafe<StartedQuery>();
  #query: AgentQuery | null = null;
  readonly #startedWithModel: string | undefined;
  #now: OnTheProcess;
  #tasksRun: () => boolean = () => false;

  /** `picks` and `mode` are those of the Turn that starts the process. */
  constructor(picks: OptionPicks, mode: ReportedMode) {
    const startedWith = pickedOptions(picks);
    this.#startedWithModel = startedWith.model;
    this.#now = { model: startedWith.model, effort: startedWith.effort, mode };
  }

  /** Notes Claude Code's query as the Agent SDK started it, before it began its conversation. */
  opened(query: AgentQuery): void {
    this.#query = query;
  }

  /** Reads from `tasksRun` whether a Background Task runs on the process. */
  watchTasks(tasksRun: () => boolean): void {
    this.#tasksRun = tasksRun;
  }

  /** Notes the mode Claude Code says it is in, as a turn starts and when it changes. */
  modeSeen(mode: ReportedMode): void {
    this.#now = { ...this.#now, mode };
  }

  // A pick back to Default, or another Model on a program replaced on disk while no Background Task
  // runs, needs a new process, as in T3 Code (#90,
  // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2715-2725`, `:16382-16393`).
  /** Whether the process takes a next Turn with `picks`, its Permission Mode aside. */
  takesNextTurn(picks: OptionPicks): Effect.Effect<boolean> {
    return Effect.suspend(() => {
      const next = pickedOptions(picks);
      const now = this.#now;
      if (
        (next.model === undefined && now.model !== undefined) ||
        (next.effort === undefined && now.effort !== undefined)
      ) {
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
    const steps: ReadonlyArray<() => Setting<Field> | null> = [
      () =>
        model === undefined || model === this.#now.model
          ? null
          : { field: "model", value: model, call: (running) => running.setModel(model) },
      () =>
        effort === undefined || effort === this.#now.effort
          ? null
          : {
              field: "effort",
              value: effort,
              call: (running) => running.applyFlagSettings({ effortLevel: effort }),
            },
      () =>
        mode === this.#now.mode
          ? null
          : { field: "mode", value: mode, call: (running) => running.setPermissionMode(mode) },
    ];
    return steps.reduce<Effect.Effect<SettingsOfNextTurn>>(
      (before, step) =>
        Effect.filterOrElse(
          before,
          (answer) => answer._tag === "NotTaken" || !goOn(),
          () => {
            const setting = step();
            return setting === null ? Effect.succeed(taken) : this.#set(setting);
          },
        ),
      Effect.succeed(taken),
    );
  }

  #set<F extends Field>(setting: Setting<F>): Effect.Effect<SettingsOfNextTurn> {
    return Effect.suspend(() => {
      const before = this.#now[setting.field];
      this.#note(setting.field, unknownOnTheProcess);
      return setWithinTheLimit(this.started, setting.call).pipe(
        Effect.map((set): SettingsOfNextTurn =>
          Option.isSome(set) ? taken : { _tag: "NotTaken", words: null },
        ),
        Effect.catch((error) =>
          Effect.succeed<SettingsOfNextTurn>({ _tag: "NotTaken", words: error.message }),
        ),
        Effect.tap((answer) => {
          if (answer._tag === "Taken") {
            return Effect.sync(() => this.#note(setting.field, setting.value));
          }
          if (answer.words !== null) {
            this.#noteIfUnknown(setting.field, before);
          }
          return Effect.logWarning(
            `Claude Code did not take the ${fieldNames[setting.field]} of the next Turn.`,
            { words: answer.words },
          );
        }),
      );
    });
  }

  #note<F extends Field>(field: F, value: OnTheProcess[F]): void {
    this.#now = { ...this.#now, [field]: value };
  }

  #noteIfUnknown<F extends Field>(field: F, value: OnTheProcess[F]): void {
    if (this.#now[field] === unknownOnTheProcess) {
      this.#note(field, value);
    }
  }
}

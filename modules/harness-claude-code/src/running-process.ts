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

const takenOrNot = Symbol("takenOrNot");

interface OnTheProcess {
  readonly model: string | undefined | typeof takenOrNot;
  readonly effort: EffortLevel | undefined | typeof takenOrNot;
}

/** One setting a next Turn sets on the running query before its message. */
interface Setting {
  /** What it sets, for the log. */
  readonly what: string;
  readonly call: (running: StartedQuery) => Effect.Effect<void, AgentSdkFailed>;
  readonly took?: () => void;
  readonly notAnswered?: () => void;
}

/** The Permission Mode a next Turn runs in, and the one Claude Code is in as far as it reported. */
export interface ModeOfNextTurn {
  readonly wanted: SettableMode;
  readonly live: () => ReportedMode;
  readonly took: () => void;
}

const setOne = (started: Deferred.Deferred<StartedQuery>, setting: Setting) =>
  setWithinTheLimit(started, setting.call).pipe(
    Effect.map((set): SettingsOfNextTurn =>
      Option.isSome(set) ? taken : { _tag: "NotTaken", words: null },
    ),
    Effect.catch((error) =>
      Effect.succeed<SettingsOfNextTurn>({ _tag: "NotTaken", words: error.message }),
    ),
    Effect.tap((answer) => {
      if (answer._tag === "Taken") {
        return Effect.sync(() => setting.took?.());
      }
      if (answer.words === null) {
        setting.notAnswered?.();
      }
      return Effect.logWarning(`Claude Code did not take the ${setting.what} of the next Turn.`, {
        words: answer.words,
      });
    }),
  );

/**
 * What a stream's Claude Code process runs with, as far as the Turns after its first need to know:
 * what a next Turn can change on it, and what only a new process takes.
 */
export class RunningProcess {
  /** Claude Code's query, once it has begun its Harness Conversation. */
  readonly started = Deferred.makeUnsafe<StartedQuery>();
  #query: AgentQuery | null = null;
  readonly #startedWithModel: string | undefined;
  #now: OnTheProcess;
  #tasksRun: () => boolean = () => false;

  /** `picks` are those of the Turn that starts the process. */
  constructor(picks: OptionPicks) {
    const startedWith = pickedOptions(picks);
    this.#startedWithModel = startedWith.model;
    this.#now = { model: startedWith.model, effort: startedWith.effort };
  }

  /** Notes Claude Code's query as the Agent SDK started it, before it began its conversation. */
  opened(query: AgentQuery): void {
    this.#query = query;
  }

  /** Reads from `tasksRun` whether a Background Task runs on the process. */
  watchTasks(tasksRun: () => boolean): void {
    this.#tasksRun = tasksRun;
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
    mode: ModeOfNextTurn,
    goOn: () => boolean,
  ): Effect.Effect<SettingsOfNextTurn> {
    const { effort, model } = pickedOptions(picks);
    const steps: ReadonlyArray<() => Setting | null> = [
      () =>
        model === undefined || model === this.#now.model
          ? null
          : this.#setting("Model", (running) => running.setModel(model), { model }),
      () =>
        effort === undefined || effort === this.#now.effort
          ? null
          : this.#setting(
              "effort level",
              (running) => running.applyFlagSettings({ effortLevel: effort }),
              { effort },
            ),
      () =>
        mode.live() === mode.wanted
          ? null
          : {
              what: "mode",
              call: (running) => running.setPermissionMode(mode.wanted),
              took: mode.took,
            },
    ];
    return steps.reduce<Effect.Effect<SettingsOfNextTurn>>(
      (before, step) =>
        Effect.filterOrElse(
          before,
          (answer) => answer._tag === "NotTaken" || !goOn(),
          () => {
            const setting = step();
            return setting === null ? Effect.succeed(taken) : setOne(this.started, setting);
          },
        ),
      Effect.succeed(taken),
    );
  }

  #setting(
    what: string,
    call: Setting["call"],
    set: { readonly model: string } | { readonly effort: EffortLevel },
  ): Setting {
    const field = "model" in set ? "model" : "effort";
    return {
      what,
      call,
      took: () => {
        this.#now = { ...this.#now, ...set };
      },
      notAnswered: () => {
        this.#now = { ...this.#now, [field]: takenOrNot };
      },
    };
  }
}

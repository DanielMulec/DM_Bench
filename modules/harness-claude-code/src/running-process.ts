import type { EffortLevel } from "@anthropic-ai/claude-agent-sdk";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Option } from "effect";

import type { AgentSdkFailed } from "./agent-sdk.ts";
import type { SettableMode } from "./modes.ts";
import { pickedOptions } from "./options.ts";
import type { StartedQuery } from "./turn-query.ts";

type Picked = ReturnType<typeof pickedOptions>;

// After it, or on a refusal, an approved plan is allowed all the same, in the mode Claude Code
// leaves its plan mode for, which asks at least as much as the Session's (#46).
/** How long Claude Code is given for each setting of a next Turn, and of an approved plan. */
export const modeChangeLimit = Duration.seconds(5);

/** A call on the running query, within `modeChangeLimit`. */
export const setWithinTheLimit = (
  started: Deferred.Deferred<StartedQuery>,
  call: (running: StartedQuery) => Effect.Effect<void, AgentSdkFailed>,
) => Deferred.await(started).pipe(Effect.flatMap(call), Effect.timeoutOption(modeChangeLimit));

/**
 * How Claude Code took what was set before a next Turn's message is handed in; `words` is null
 * when it gave no answer within `modeChangeLimit`. A Turn whose settings were not all taken fails,
 * and no message of it is handed in, as also once it was stopped while they were set.
 */
export type SettingsOfNextTurn =
  | { readonly _tag: "Taken" }
  | { readonly _tag: "NotTaken"; readonly words: string | null };

const taken: SettingsOfNextTurn = { _tag: "Taken" };

/** One setting a next Turn sets on the running query before its message. */
interface Setting {
  /** What it sets, for the log. */
  readonly what: string;
  readonly call: (running: StartedQuery) => Effect.Effect<void, AgentSdkFailed>;
  /** What follows once Claude Code took it. */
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
    Effect.tap((answer) =>
      answer._tag === "Taken"
        ? Effect.sync(setting.took)
        : Effect.logWarning(`Claude Code did not take the ${setting.what} of the next Turn.`, {
            words: answer.words,
          }),
    ),
  );

/**
 * What a stream's Claude Code process runs with, for the Turns after its first: its query, the
 * Model and effort level it started with and has taken since, and whether a Background Task runs
 * on it.
 */
export class RunningProcess {
  /** Claude Code's query, once it has started its session. */
  readonly started = Deferred.makeUnsafe<StartedQuery>();
  readonly #startedWith: Picked;
  #now: Picked;
  #tasksRun: () => boolean = () => false;

  /** `picks` are those of the Turn that starts the process. */
  constructor(picks: OptionPicks) {
    this.#startedWith = pickedOptions(picks);
    this.#now = this.#startedWith;
  }

  /** Reads from `tasksRun` whether a Background Task runs on the process. */
  watchTasks(tasksRun: () => boolean): void {
    this.#tasksRun = tasksRun;
  }

  // A pick back to Default, or another Model on a program replaced on disk while no Background Task
  // runs, needs a new process, as in T3 Code (#90,
  // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2715-2725`, `:16382-16393`).
  /** Whether the process takes a next Turn with `picks`, its Permission Mode aside. */
  takes(picks: OptionPicks): Effect.Effect<boolean> {
    return Effect.suspend(() => {
      const next = pickedOptions(picks);
      const now = this.#now;
      if (
        (next.model === undefined && now.model !== undefined) ||
        (next.effort === undefined && now.effort !== undefined)
      ) {
        return Effect.succeed(false);
      }
      if (
        next.model === this.#startedWith.model ||
        this.#tasksRun() ||
        !Deferred.isDoneUnsafe(this.started)
      ) {
        return Effect.succeed(true);
      }
      return Effect.map(
        Effect.flatMap(Deferred.await(this.started), (running) => running.programReplaced),
        (replaced) => !replaced,
      );
    });
  }

  // The Model, then the effort level, then the mode, as Orca sets them (#90,
  // `references/orca/src/main/claude/structured/launch/claude-structured-message-options.ts:51-146`).
  /** Sets what a next Turn changed on the running query, each within `modeChangeLimit`, until one is not taken. */
  setForNextTurn(picks: OptionPicks, mode: SettableMode | null): Effect.Effect<SettingsOfNextTurn> {
    return Effect.suspend(() => {
      const { effort, model } = pickedOptions(picks);
      const settings: ReadonlyArray<Setting> = [
        ...(model === undefined || model === this.#now.model
          ? []
          : [this.#setting("Model", (running) => running.setModel(model), { model })]),
        ...(effort === undefined || effort === this.#now.effort
          ? []
          : [
              this.#setting(
                "effort level",
                (running) => running.applyFlagSettings({ effortLevel: effort }),
                { effort },
              ),
            ]),
        ...(mode === null
          ? []
          : [
              {
                what: "mode",
                call: (running: StartedQuery) => running.setPermissionMode(mode),
                took: () => {},
              },
            ]),
      ];
      return settings.reduce<Effect.Effect<SettingsOfNextTurn>>(
        (before, setting) =>
          Effect.filterOrElse(
            before,
            (answer) => answer._tag === "NotTaken",
            () => setOne(this.started, setting),
          ),
        Effect.succeed(taken),
      );
    });
  }

  #setting(
    what: string,
    call: Setting["call"],
    set: { readonly model: string } | { readonly effort: EffortLevel },
  ): Setting {
    return {
      what,
      call,
      took: () => {
        this.#now = { ...this.#now, ...set };
      },
    };
  }
}

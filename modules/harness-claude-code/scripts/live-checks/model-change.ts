import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { Effect } from "effect";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { cheapestModel, liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { claudeProcesses, pidOf } from "../processes.ts";
import { streamChecks, structuredCallsOf } from "./check.ts";
import type { Check } from "./check.ts";
import { startedInAMode } from "./mode-change.ts";

const twoTurns = ["Reply with the single word ok.", "Reply with the single word ok."];

const otherModel = "sonnet";

/** The picks of the first and of the second Turn, for each live check of #90. */
export const modelChange = {
  model: [{ [modelOption]: cheapestModel }, { [modelOption]: otherModel }],
  thinkingLevel: [
    { [modelOption]: cheapestModel, [thinkingLevelOption]: "low" },
    { [modelOption]: cheapestModel, [thinkingLevelOption]: "high" },
  ],
} as const satisfies Record<string, readonly [OptionPicks, OptionPicks]>;

export const modelChangeHeading = {
  model: `A Turn on ${cheapestModel}, then the Session set to ${otherModel}, then a Turn:`,
  thinkingLevel: `A Turn on ${cheapestModel} at low, then the Session set to high, then a Turn:`,
} as const satisfies Record<keyof typeof modelChange, string>;

/** How Claude Code answered a call that set a Model or an effort level on its running query. */
interface Answered {
  readonly call: string;
  /** Claude Code's words on a refusal, or null where it took it. */
  readonly refused: string | null;
}

const answering = (sdk: AgentSdk, answered: Array<Answered>): AgentSdk => {
  const noted = <E extends { readonly message: string }>(
    call: string,
    set: Effect.Effect<void, E>,
  ): Effect.Effect<void, E> =>
    set.pipe(
      Effect.tap(() => Effect.sync(() => answered.push({ call, refused: null }))),
      Effect.tapError((error) =>
        Effect.sync(() => answered.push({ call, refused: error.message })),
      ),
    );
  return {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        setModel: (model) => noted(`setModel ${model}`, running.setModel(model)),
        applyFlagSettings: (settings) =>
          noted(`applyFlagSettings ${settings.effortLevel}`, running.applyFlagSettings(settings)),
      })),
  };
};

/** What a live check of #90 saw: the journey, its queries and calls, and the Turns' processes. */
export interface ModelChangeRun {
  readonly result: JourneyResult;
  readonly entries: ReadonlyArray<Entry>;
  readonly answered: ReadonlyArray<Answered>;
  /** The Turns' Claude Code processes running once the first Turn had ended. */
  readonly afterTheFirst: ReadonlyArray<string>;
}

/**
 * Runs two Turns on the Harness behind `sdk`, the Session set to the first picks and then to the
 * second between them, with Project Trust off; spends usage.
 */
export const liveModelChange = Effect.fnUntraced(function* (
  sdk: AgentSdk,
  [before, after]: readonly [OptionPicks, OptionPicks],
) {
  const entries: Array<Entry> = [];
  const answered: Array<Answered> = [];
  const afterTheFirst: Array<string> = [];
  const result = yield* liveJourney(recordingThrough(answering(sdk, answered), entries), twoTurns, {
    projectTrust: false,
    permissionMode: "askForApproval",
    picks: before,
    betweenTurns: ({ client, sessionId }) =>
      Effect.andThen(
        Effect.sync(() => {
          afterTheFirst.push(...claudeProcesses().filter(startedInAMode));
        }),
        client.ChangeSessionSettings({ sessionId, picks: after }).pipe(Effect.orDie),
      ),
  });
  return { result, entries, answered, afterTheFirst } satisfies ModelChangeRun;
});

const pidsOf = (entries: ReadonlyArray<string>) => entries.flatMap((entry) => pidOf(entry) ?? []);

/** The Models Claude Code named on its answers after the second message was handed in. */
export const modelsOfTheSecondAnswer = (entries: ReadonlyArray<Entry>) => {
  const second = entries.flatMap((entry, at) => ("in" in entry ? [at] : []))[1] ?? entries.length;
  return entries
    .slice(second)
    .flatMap((entry) =>
      "out" in entry && entry.out.type === "assistant" ? [entry.out.message.model] : [],
    );
};

const sameProcessChecks = ({ afterTheFirst, result }: ModelChangeRun): ReadonlyArray<Check> => {
  const firstPids = pidsOf(afterTheFirst);
  const secondPids = pidsOf(result.runningDuringTurn.filter(startedInAMode));
  return [
    [
      "one Claude Code process ran after the first Turn, and the same process answered the second",
      firstPids.length === 1 && secondPids.length === 1 && secondPids[0] === firstPids[0],
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

const commonChecks = (run: ModelChangeRun, first: OptionPicks): ReadonlyArray<Check> => {
  const turns = [...heldOf(run.result.updates).turns.values()];
  const queries = run.entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  return [
    ...streamChecks(run.result),
    [
      "the two Turns ended as completed",
      turns.length === 2 && turns.every((turn) => turn.end?.reason === "completed"),
    ],
    [
      "one query ran, started with the first Turn's picks",
      queries.length === 1 &&
        queries[0]?.model === first[modelOption] &&
        queries[0]?.effort === first[thinkingLevelOption],
    ],
    [
      "no mode was set on the running process",
      structuredCallsOf(run.entries).every((call) => !("setPermissionMode" in call)),
    ],
  ];
};

/** The checks of the live check of a changed Model. */
export const modelChecks = (run: ModelChangeRun): ReadonlyArray<Check> => {
  const turns = [...heldOf(run.result.updates).turns.values()];
  const models = modelsOfTheSecondAnswer(run.entries);
  const usage = turns[1]?.usage?.models ?? [];
  return [
    ...commonChecks(run, modelChange.model[0]),
    [
      `${otherModel} was set on the running query before the second message, and Claude Code took it without an error`,
      structuredCallsOf(run.entries).some(
        (call) => "setModel" in call && call.setModel === otherModel,
      ) &&
        run.answered.length === 1 &&
        run.answered[0]?.call === `setModel ${otherModel}` &&
        run.answered[0].refused === null,
    ],
    [
      `Claude Code named a ${otherModel} Model on the second answer and in its usage, and no ${cheapestModel} one`,
      models.length > 0 &&
        models.every((model) => model.includes(otherModel)) &&
        usage.length > 0 &&
        usage.every((model) => model.includes(otherModel)),
    ],
    ...sameProcessChecks(run),
  ];
};

/** The checks of the live check of a changed thinking level. */
export const thinkingLevelChecks = (run: ModelChangeRun): ReadonlyArray<Check> => [
  ...commonChecks(run, modelChange.thinkingLevel[0]),
  [
    "high was set on the running query as its effort level before the second message, and Claude Code answered the call without an error",
    run.answered.length === 1 &&
      run.answered[0]?.call === "applyFlagSettings high" &&
      run.answered[0].refused === null,
  ],
  ...sameProcessChecks(run),
];

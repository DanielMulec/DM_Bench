import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { Effect } from "effect";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import type { Entry, SettingCall } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { cheapestModel, liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { turnProcesses, turnProcessIds } from "../processes.ts";
import { streamChecks, structuredCallsOf } from "./check.ts";
import type { Check } from "./check.ts";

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
  readonly call: SettingCall;
  /** Claude Code's words on a refusal, or null where it took it. */
  readonly refused: string | null;
  /** How many of the run's entries were noted when Claude Code answered. */
  readonly afterEntries: number;
}

const answering = (
  sdk: AgentSdk,
  entries: ReadonlyArray<Entry>,
  answered: Array<Answered>,
): AgentSdk => {
  const noted = <E extends { readonly message: string }>(
    call: SettingCall,
    set: Effect.Effect<void, E>,
  ): Effect.Effect<void, E> =>
    set.pipe(
      Effect.tap(() =>
        Effect.sync(() => answered.push({ call, refused: null, afterEntries: entries.length })),
      ),
      Effect.tapError((error) =>
        Effect.sync(() =>
          answered.push({ call, refused: error.message, afterEntries: entries.length }),
        ),
      ),
    );
  return {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        setModel: (model) => noted({ setModel: model }, running.setModel(model)),
        applyFlagSettings: ({ effortLevel }) =>
          noted({ applyFlagSettings: { effortLevel } }, running.applyFlagSettings({ effortLevel })),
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
  const result = yield* liveJourney(
    recordingThrough(answering(sdk, entries, answered), entries),
    twoTurns,
    {
      projectTrust: false,
      permissionMode: "askForApproval",
      picks: before,
      betweenTurns: ({ client, sessionId }) =>
        Effect.andThen(
          Effect.sync(() => {
            afterTheFirst.push(...turnProcesses());
          }),
          client.ChangeSessionSettings({ sessionId, picks: after }).pipe(Effect.orDie),
        ),
    },
  );
  return { result, entries, answered, afterTheFirst } satisfies ModelChangeRun;
});

const secondHandedIn = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry, at) => ("in" in entry ? [at] : []))[1] ?? entries.length;

/** The Models Claude Code named on its answers after the second message was handed in. */
export const modelsOfTheSecondAnswer = (entries: ReadonlyArray<Entry>) =>
  entries
    .slice(secondHandedIn(entries))
    .flatMap((entry) =>
      "out" in entry && entry.out.type === "assistant" ? [entry.out.message.model] : [],
    );

const tookAloneBeforeTheSecond = (run: ModelChangeRun, call: SettingCall): boolean => {
  const [only, ...others] = run.answered;
  return (
    only !== undefined &&
    others.length === 0 &&
    JSON.stringify(only.call) === JSON.stringify(call) &&
    only.refused === null &&
    only.afterEntries <= secondHandedIn(run.entries)
  );
};

const sameProcessChecks = ({ afterTheFirst, result }: ModelChangeRun): ReadonlyArray<Check> => {
  const { first, second } = turnProcessIds(afterTheFirst, result.runningDuringTurn);
  return [
    [
      "one Claude Code process ran after the first Turn, and the same process answered the second",
      first.length === 1 && second.length === 1 && second[0] === first[0],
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
      `Claude Code took ${otherModel} on the running query without an error before the second message was handed in`,
      tookAloneBeforeTheSecond(run, { setModel: otherModel }),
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
    "Claude Code took the effort level high on the running query without an error before the second message was handed in",
    tookAloneBeforeTheSecond(run, { applyFlagSettings: { effortLevel: "high" } }),
  ],
  ...sameProcessChecks(run),
];

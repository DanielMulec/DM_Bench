import { Effect } from "effect";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { claudeProcesses, isClaudeCodeItself, pidOf } from "../processes.ts";
import { structuredCallsOf, streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

// A Turn under "Ask for approval", then the Session set to "Accept edits" while no Turn runs, then
// a Turn that writes a file (#93).
const modeChange = [
  "Reply with the single word ok.",
  "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok.",
];

export const modeChangeHeading =
  'A Turn under "Ask for approval", then the Session set to "Accept edits", then a Turn that writes a file:';

// A Turn's query starts Claude Code with `--permission-mode=`; DM Bench's title call starts it
// with none (#93, `src/title-call.ts`).
export const startedInAMode = (entry: string): boolean =>
  isClaudeCodeItself(entry) && entry.includes(" --permission-mode=");

/** What the live check of #93 saw: the journey, its queries, and the Turns' processes. */
export interface ModeChangeRun {
  readonly result: JourneyResult;
  readonly entries: ReadonlyArray<Entry>;
  /** The Turns' Claude Code processes running once the first Turn had ended. */
  readonly afterTheFirst: ReadonlyArray<string>;
}

/** Runs `modeChange` on the Harness behind `sdk`, with Project Trust off; spends usage. */
export const liveModeChange = Effect.fnUntraced(function* (sdk: AgentSdk) {
  const entries: Array<Entry> = [];
  const afterTheFirst: Array<string> = [];
  const result = yield* liveJourney(recordingThrough(sdk, entries), modeChange, {
    projectTrust: false,
    permissionMode: "askForApproval",
    modeAfterFirst: "acceptEdits",
    replies: ["deny"],
    betweenTurns: () =>
      Effect.sync(() => {
        afterTheFirst.push(...claudeProcesses().filter(startedInAMode));
      }),
  });
  return { result, entries, afterTheFirst } satisfies ModeChangeRun;
});

const pidsOf = (entries: ReadonlyArray<string>) => entries.flatMap((entry) => pidOf(entry) ?? []);

export const modeChangeChecks = ({
  afterTheFirst,
  entries,
  result,
}: ModeChangeRun): ReadonlyArray<Check> => {
  const held = heldOf(result.updates);
  const [first, second] = [...held.turns.values()];
  const queries = entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  const firstPids = pidsOf(afterTheFirst);
  const secondPids = pidsOf(result.runningDuringTurn.filter(startedInAMode));
  return [
    ...streamChecks(result),
    [
      "the two Turns ended as completed",
      held.turns.size === 2 &&
        [...held.turns.values()].every((turn) => turn.end?.reason === "completed"),
    ],
    [
      'the first query started in Claude Code\'s default mode for "Ask for approval", the second in "acceptEdits", resuming the first Turn\'s conversation, neither with the option that permits bypassing',
      queries.length === 2 &&
        queries[0]?.permissionMode === "default" &&
        queries[1]?.permissionMode === "acceptEdits" &&
        first?.conversation.conversationId !== undefined &&
        first.conversation.conversationId !== null &&
        queries[1].resume === first.conversation.conversationId &&
        queries.every((query) => !query.allowDangerouslySkipPermissions),
    ],
    [
      "no mode was set on a running process",
      structuredCallsOf(entries).every((call) => !("setPermissionMode" in call)),
    ],
    [
      'under "Accept edits" Claude Code wrote the file without asking',
      second !== undefined &&
        [...held.items.values()].every(
          (item) => item.turnId !== second.id || item.content._tag !== "HarnessRequest",
        ) &&
        result.inWorkingFolder.includes("notes.txt"),
    ],
    [
      "one Claude Code process ran after the first Turn, and a process of another id answered the second",
      firstPids.length === 1 && secondPids.length === 1 && !secondPids.includes(firstPids[0] ?? 0),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

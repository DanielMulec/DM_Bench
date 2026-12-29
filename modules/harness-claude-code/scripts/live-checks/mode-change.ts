import { Effect } from "effect";

import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { claudeProcesses, isClaudeCodeItself } from "../processes.ts";
import { streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

/**
 * A Turn under "Ask for approval", then the Session set to "Accept edits" while no Turn runs, then
 * a Turn that writes a file (#93).
 */
export const modeChange = [
  "Reply with the single word ok.",
  "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok.",
];

const runsATurn = (entry: string): boolean =>
  isClaudeCodeItself(entry) && entry.includes(" --permission-mode=");

/** The Turns' Claude Code processes seen once the first Turn had ended, as the journey notes them. */
export interface SeenAfterTheFirst {
  readonly processes: Array<string>;
}

export const modeChangeOptions = (seen: SeenAfterTheFirst): JourneyOptions => ({
  projectTrust: false,
  permissionMode: "askForApproval",
  modeAfterFirst: "acceptEdits",
  replies: ["deny"],
  betweenTurns: () =>
    Effect.sync(() => {
      seen.processes.push(...claudeProcesses().filter(runsATurn));
    }),
});

const callsOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" ? [entry.call] : [],
  );

export const modeChangeChecks = (
  result: JourneyResult,
  entries: ReadonlyArray<Entry>,
  seen: SeenAfterTheFirst,
): ReadonlyArray<Check> => {
  const held = heldOf(result.updates);
  const turns = [...held.turns.values()];
  const second = turns[1];
  const queries = entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  const answeringTheSecond = result.runningDuringTurn.filter(runsATurn);
  const [first] = seen.processes;
  return [
    ...streamChecks(result),
    [
      "the two Turns ended as completed",
      turns.length === 2 && turns.every((turn) => turn.end?.reason === "completed"),
    ],
    [
      'the first query started in Claude Code\'s default mode for "Ask for approval", the second in "acceptEdits", resuming the first\'s conversation, neither with the option that permits bypassing',
      queries.length === 2 &&
        queries[0]?.permissionMode === "default" &&
        queries[1]?.permissionMode === "acceptEdits" &&
        queries[1].resume !== null &&
        queries.every((query) => !query.allowDangerouslySkipPermissions),
    ],
    [
      "no mode was set on a running process",
      callsOf(entries).every((call) => !("setPermissionMode" in call)),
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
      "one Claude Code process ran after the first Turn, and another answered the second",
      seen.processes.length === 1 &&
        first !== undefined &&
        answeringTheSecond.length === 1 &&
        !answeringTheSecond.includes(first),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

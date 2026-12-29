import type { SessionItem, SessionUpdate } from "@dm-bench/core/shapes";

import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { isClaudeCodeItself } from "../processes.ts";
import { streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

/**
 * Two commands in the background and a file written under "Ask for approval"; a file written
 * once the Session is set to Full access while they run; and a long answer the user stops. The
 * journey then stops the first command alone, and the other with "Stop all".
 */
export const taskStops = [
  "Use the Bash tool twice in one message, each call with run_in_background set to true: first to run the command sleep 300, then to run the command sleep 301. Do not wait for them. Then use the Write tool once to create the file a.txt with the text a. Then reply with the single word started.",
  "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok.",
  "Write the numbers from one to three hundred as English words, one per line, and nothing else.",
];

export const taskStopOptions: JourneyOptions = {
  permissionMode: "askForApproval",
  replies: ["allow"],
  modeAfterFirst: "fullAccess",
  stopLastTurn: true,
  stopTasks: true,
};

type Held = ReturnType<typeof heldOf>;

const tasksOf = (held: Held) =>
  [...held.items.values()].filter((item) => item.content._tag === "BackgroundTask");

const heldWhen = (updates: ReadonlyArray<SessionUpdate>, holds: (held: Held) => boolean) => {
  const place = updates.findIndex((_, at) => holds(heldOf(updates.slice(0, at + 1))));
  return place < 0 ? undefined : heldOf(updates.slice(0, place + 1));
};

const requestsOf = (held: Held, turnId: string | undefined) =>
  [...held.items.values()].filter(
    (item) => item.turnId === turnId && item.content._tag === "HarnessRequest",
  );

const isWriteAsked = (request: SessionItem | undefined): boolean =>
  request?.content._tag === "HarnessRequest" &&
  request.content.request._tag === "Permission" &&
  request.content.request.tool === "Write";

const callsOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" ? [entry.call] : [],
  );

const modeChecks = (result: JourneyResult, entries: ReadonlyArray<Entry>): ReadonlyArray<Check> => {
  const held = heldOf(result.updates);
  const [first, second] = [...held.turns.values()];
  const queries = entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  const setToFullAccess = callsOf(entries).some(
    (call) => "setPermissionMode" in call && call.setPermissionMode === "bypassPermissions",
  );
  return [
    [
      'one process ran the Turns, started under "Ask for approval" with the option that permits Full access',
      queries.length === 1 &&
        queries[0]?.permissionMode === "default" &&
        queries[0].allowDangerouslySkipPermissions,
    ],
    [
      'Claude Code still asked about the Write under "Ask for approval", and the first Turn ended once it was allowed',
      isWriteAsked(requestsOf(held, first?.id)[0]) && first?.end?.reason === "completed",
    ],
    [
      "set to Full access between the Turns while the commands ran, Claude Code wrote the second file without a request, on the same process",
      setToFullAccess &&
        second?.end?.reason === "completed" &&
        requestsOf(held, second.id).length === 0 &&
        result.inWorkingFolder.includes("notes.txt"),
    ],
  ];
};

const stopChecks = (result: JourneyResult, entries: ReadonlyArray<Entry>): ReadonlyArray<Check> => {
  const held = heldOf(result.updates);
  const [first, , third] = [...held.turns.values()];
  const [one, other] = tasksOf(held);
  const thirdEnded = heldWhen(
    result.updates,
    (now) => third !== undefined && (now.turns.get(third.id)?.end ?? null) !== null,
  );
  const oneClosed = heldWhen(
    result.updates,
    (now) => one !== undefined && (now.items.get(one.id)?.closing ?? null) !== null,
  );
  const otherWhenOneClosed =
    other === undefined ? undefined : oneClosed?.items.get(other.id)?.closing;
  return [
    [
      "both commands ran in the background as Background Tasks of the first Turn",
      one?.turnId === first?.id && other?.turnId === first?.id,
    ],
    [
      "the stop of the third Turn ended it as interrupted and left both commands running",
      third?.end?.reason === "interrupted" &&
        thirdEnded !== undefined &&
        tasksOf(thirdEnded).length === 2 &&
        tasksOf(thirdEnded).every((task) => task.closing === null),
    ],
    [
      'the first command stopped closed as interrupted, which reads "stopped", with Claude Code\'s line, while the other still ran',
      one?.closing === "interrupted" &&
        one.content._tag === "BackgroundTask" &&
        one.content.endLine !== null &&
        otherWhenOneClosed === null,
    ],
    [
      "Stop all stopped the other command, which also closed as interrupted",
      other?.closing === "interrupted" &&
        callsOf(entries).filter((call) => "stopTask" in call).length === 2,
    ],
  ];
};

export const taskStopChecks = (
  result: JourneyResult,
  entries: ReadonlyArray<Entry>,
): ReadonlyArray<Check> => [
  ...streamChecks(result),
  ...modeChecks(result, entries),
  ...stopChecks(result, entries),
  [
    "Claude Code's process still ran past the wait for a Turn of its own once the last command had stopped",
    result.runningPastTheNoticeWait.some(isClaudeCodeItself),
  ],
  ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
];

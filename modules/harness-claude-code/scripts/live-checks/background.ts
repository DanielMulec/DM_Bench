import type { SessionUpdate } from "@dm-bench/core/shapes";

import { heldOf } from "../held.ts";
import type { JourneyResult } from "../journey-types.ts";
import { isClaudeCodeItself } from "../processes.ts";
import { streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

/**
 * A command in the background that runs past its Turn, and a message sent while it runs; the
 * journey waits for the Turn Claude Code starts when the command ends.
 */
export const backgroundCommand = [
  "Use the Bash tool once, with run_in_background set to true, to run the command sleep 8. Do not wait for it. Then reply with the single word started.",
  "Reply with the single word meanwhile.",
];

const placeOfFirstUpdateWhere = (
  updates: ReadonlyArray<SessionUpdate>,
  holds: (held: ReturnType<typeof heldOf>) => boolean,
): number => updates.findIndex((_, place) => holds(heldOf(updates.slice(0, place + 1))));

export const backgroundChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const [first, second, third] = [...turns.values()];
  const task = [...items.values()].find((item) => item.content._tag === "BackgroundTask");
  const firstEnded = placeOfFirstUpdateWhere(
    result.updates,
    (held) => first !== undefined && (held.turns.get(first.id)?.end ?? null) !== null,
  );
  const taskClosed = placeOfFirstUpdateWhere(result.updates, (held) =>
    [...held.items.values()].some(
      (item) => item.content._tag === "BackgroundTask" && item.closing !== null,
    ),
  );
  return [
    ...streamChecks(result),
    [
      "the command ran in the background as a Background Task of the first Turn",
      task !== undefined && task.turnId === first?.id,
    ],
    [
      "the first Turn ended while the command still ran",
      firstEnded >= 0 && taskClosed > firstEnded,
    ],
    [
      "the Session's row said working once the first Turn had ended and the command ran",
      result.rowsTold.find((row) => row.turnEnd?.turn === first?.id)?.state === "working",
    ],
    [
      "the message sent while the command ran was answered on the same Harness Conversation",
      second?.end?.reason === "completed" &&
        second.harnessStarted === null &&
        second.conversation.id === first?.conversation.id,
    ],
    [
      "the command's Background Task closed as completed, with Claude Code's line about it",
      task?.closing === "completed" &&
        task.content._tag === "BackgroundTask" &&
        task.content.endLine !== null,
    ],
    [
      "the command's end started a Turn of Claude Code's own, without a user message, naming the command, which ended as completed",
      third !== undefined &&
        task !== undefined &&
        third.harnessStarted?.task === task.id &&
        third.end?.reason === "completed" &&
        ![...items.values()].some(
          (item) => item.turnId === third.id && item.content._tag === "UserMessage",
        ),
    ],
    [
      "Claude Code's process still ran past the wait for a Turn of its own once the Turn its command started had ended",
      result.runningPastTheNoticeWait.some(isClaudeCodeItself),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

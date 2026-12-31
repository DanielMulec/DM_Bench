import { cheapestModel } from "../journey.ts";
import { queuedMessage, waitsAlone } from "../queue-after-a-kill-journey.ts";
import { isClaudeCodeItself } from "../processes.ts";
import type { QueueAfterAKill } from "../queue-after-a-kill-journey.ts";
import { ranOnTheCheapestModel } from "./check.ts";
import type { Check } from "./check.ts";

export const queueAfterAKillHeading = "A Host killed while a Queued Message waits:";

export const queueAfterAKillChecks = (result: QueueAfterAKill): ReadonlyArray<Check> => {
  const { after, before, entries, queuedAs } = result;
  return [
    [
      `the second Turn and a Claude Code process ran and the message waited, not held, as the Host's process ${result.pid} was killed`,
      result.pid !== undefined &&
        result.runningAtTheKill.some(isClaudeCodeItself) &&
        before.turns.length === 2 &&
        waitsAlone(before, queuedAs, false),
    ],
    [
      "nothing the killed Host had started, Claude Code among it, is left a while after",
      result.leftAfterTheKill.length === 0,
    ],
    [
      "after the next start the Queued Message is there and held, and still is a while later",
      result.foundHeld && after !== undefined && waitsAlone(after, queuedAs, true),
    ],
    [
      "the Turn that ran is cut off, and no other was started",
      after?.turns.map(({ end }) => end?.reason).join() === "completed,hostStopped",
    ],
    [
      `the next Host handed Claude Code nothing: no query for a Turn (${result.queries}) and no process for one (${result.turnProcesses.length})`,
      result.queries === 0 && result.turnProcesses.length === 0,
    ],
    [
      `Claude Code's conversation holds the same messages of the user's as at the kill (${entries.before.length}), and not the queued one`,
      entries.before.length > 0 &&
        JSON.stringify(entries.after) === JSON.stringify(entries.before) &&
        entries.after.every(({ text }) => !text.includes(queuedMessage)),
    ],
    [
      `the completed Turn ran on a ${cheapestModel} Model`,
      ranOnTheCheapestModel(after?.turns ?? []),
    ],
    ["no Claude Code process is left at the end", result.leftAtTheEnd.length === 0],
  ];
};

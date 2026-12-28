import type { SessionItem, SessionUpdate } from "@dm-bench/core/shapes";

import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

/**
 * A subagent in the background that outlives its Turn and asks to write a file once that Turn
 * has ended, under "Ask for approval"; the journey allows the request and waits for the Turn
 * Claude Code starts when the subagent reports back.
 */
export const backgroundSubagent = [
  "Use the Agent tool once, with run_in_background set to true, to start a subagent with this task: first use the Bash tool once to run the command sleep 6, then use the Write tool once to create the file a.txt with the text a, then reply with the single word written. Do not wait for the subagent. Then reply with the single word started.",
];

export const backgroundSubagentOptions: JourneyOptions = {
  permissionMode: "askForApproval",
  replies: ["allow"],
  awaitBackground: true,
};

/** A workflow run of one small agent, through the Agent SDK's Workflow tool. */
export const workflowRun = [
  "Use the Workflow tool once, with exactly this script and no other input: export const meta = { name: 'tiny', description: 'One small agent' }\nconst answer = await agent('Reply with the single word ok.', { model: 'haiku' })\nreturn answer\nDo not wait for the workflow. Then reply with the single word started. When you are told that the workflow ended, reply with the single word noted.",
];

export const workflowRunOptions: JourneyOptions = {
  permissionMode: "fullAccess",
  awaitBackground: true,
};

const taskOf = (items: ReadonlyMap<string, SessionItem>) =>
  [...items.values()].find((item) => item.content._tag === "BackgroundTask");

const contentOf = (task: SessionItem | undefined) =>
  task?.content._tag === "BackgroundTask" ? task.content : undefined;

const placeWhere = (result: JourneyResult, holds: (update: SessionUpdate) => boolean) =>
  result.updates.findIndex(holds);

const subagentSeen = (result: JourneyResult) => {
  const { items, turns } = heldOf(result.updates);
  const [first, second] = [...turns.values()];
  const task = taskOf(items);
  const call = contentOf(task)?.toolCall ?? null;
  const own = [...items.values()].filter((item) => call !== null && item.subagent?.id === call);
  const request = own.find((item) => item.content._tag === "HarnessRequest");
  return {
    first,
    second,
    task,
    own,
    request,
    requestOpened: placeWhere(result, (update) =>
      update.items.some((item) => item.id === request?.id),
    ),
    firstEnded: placeWhere(result, (update) =>
      update.turns.some((turn) => turn.id === first?.id && turn.end !== null),
    ),
  };
};

const ranPastItsTurn = (result: JourneyResult): ReadonlyArray<Check> => {
  const { first, firstEnded, own, request, requestOpened, task } = subagentSeen(result);
  return [
    [
      "the subagent ran in the background as a Background Task of the first Turn, of the kind subagent",
      task?.turnId === first?.id && contentOf(task)?.kind === "subagent",
    ],
    [
      "the first Turn ended while the subagent still ran, and it asked after that",
      first?.end?.reason === "completed" && firstEnded >= 0 && requestOpened > firstEnded,
    ],
    [
      "the subagent's own work, its request among it, was saved in the first Turn",
      own.length > 0 && own.every((item) => item.turnId === first?.id) && request !== undefined,
    ],
  ];
};

const reportedBack = (result: JourneyResult): ReadonlyArray<Check> => {
  const { request, second, task } = subagentSeen(result);
  return [
    [
      "the subagent's request, allowed while no Turn ran, closed as completed and its file was written",
      request?.closing === "completed" && result.inWorkingFolder.includes("a.txt"),
    ],
    [
      "the subagent reported back: its Background Task closed as completed with its report",
      task?.closing === "completed" && (contentOf(task)?.endLine ?? null) !== null,
    ],
    [
      "its end started a Turn of Claude Code's own, naming the subagent, which ended as completed",
      second?.harnessStarted?.task === task?.id && second?.end?.reason === "completed",
    ],
    [
      "Claude Code's process ended by itself once that Turn had ended",
      result.leftAfterBackground.length === 0,
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

export const backgroundSubagentChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  ...ranPastItsTurn(result),
  ...reportedBack(result),
];

/**
 * What the workflow run did, for the report: its Background Task's kind, title, closing and
 * Claude Code's line at its end, whether the Turn Claude Code started after it names it, and the
 * processes it left.
 */
export const workflowRunSeen = (result: JourneyResult) => {
  const { items, turns } = heldOf(result.updates);
  const task = taskOf(items);
  const [, after] = [...turns.values()];
  return {
    kind: contentOf(task)?.kind ?? null,
    title: contentOf(task)?.title ?? null,
    closing: task?.closing ?? null,
    endLine: contentOf(task)?.endLine ?? null,
    turnAfterNamesIt: task !== undefined && after?.harnessStarted?.task === task.id,
    processesLeft: [...result.leftAfterBackground, ...result.leftAfterStop],
  };
};

export const workflowRunChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const seen = workflowRunSeen(result);
  return [
    ...streamChecks(result),
    [
      "the workflow run was a Background Task of the kind workflow run",
      seen.kind === "workflowRun",
    ],
    [
      "it closed as completed with Claude Code's line about it",
      seen.closing === "completed" && seen.endLine !== null,
    ],
    ["the Turn Claude Code started after it names it", seen.turnAfterNamesIt],
    ["no Claude Code process is left after it", seen.processesLeft.length === 0],
  ];
};

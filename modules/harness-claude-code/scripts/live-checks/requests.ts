import { heldOf } from "../journey-steps.ts";
import type { JourneyResult } from "../journey-types.ts";
import { completedTurn, processChecks, streamChecks } from "./check.ts";
import type { Check } from "./check.ts";

export const allowedWrite = [
  "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok.",
];

export const allowingChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(result.updates);
  const writes = [...items.values()].filter(
    (item) => item.content._tag === "ToolCall" && item.content.tool === "Write",
  );
  const requests = [...items.values()].flatMap((item) =>
    item.content._tag === "HarnessRequest" ? [{ item, request: item.content.request }] : [],
  );
  return [
    ...streamChecks(result),
    [
      "Claude Code asked about the Write tool call, and the Turn waited on an open Harness Request",
      requests.length > 0 &&
        requests.every(
          ({ request }) => request._tag === "Permission" && request.tool === "Write",
        ) &&
        result.updates.some((update) =>
          update.items.some(
            (item) => item.content._tag === "HarnessRequest" && item.closing === null,
          ),
        ),
    ],
    [
      "the request names its tool call and closed as completed with the user's Allow",
      requests.every(
        ({ item, request }) =>
          item.closing === "completed" &&
          request.answer?._tag === "Allow" &&
          writes.some((write) => write.id === request.toolCall),
      ),
    ],
    [
      "the Write tool call ran and closed as completed",
      writes.length > 0 &&
        writes.every(
          (item) =>
            item.closing === "completed" &&
            item.content._tag === "ToolCall" &&
            !item.content.refused,
        ),
    ],
    ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
    [
      "the Turn went on and ended as completed",
      [...turns.values()].length === 1 &&
        [...turns.values()].every((turn) => turn.end?.reason === "completed"),
    ],
    ...processChecks(result),
  ];
};

const requestsOf = (result: JourneyResult) =>
  [...heldOf(result.updates).items.values()].filter(
    (item) => item.content._tag === "HarnessRequest",
  );

const writesOf = (result: JourneyResult) =>
  [...heldOf(result.updates).items.values()].flatMap((item) =>
    item.content._tag === "ToolCall" && item.content.tool === "Write"
      ? [{ item, call: item.content }]
      : [],
  );

export const unaskedChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  ["Claude Code asked nothing: no Harness Request was opened", requestsOf(result).length === 0],
  [
    "the Write tool call ran and closed as completed",
    writesOf(result).length > 0 &&
      writesOf(result).every(({ call, item }) => item.closing === "completed" && !call.refused),
  ],
  ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
  completedTurn(result),
  ...processChecks(result),
];

export const askedUnderFullAccessChecks = (result: JourneyResult): ReadonlyArray<Check> => [
  ...streamChecks(result),
  [
    "Claude Code asked about the Write tool call, and the request was open until the user answered",
    requestsOf(result).length === 1 &&
      result.updates.some((update) =>
        update.items.some(
          (item) => item.content._tag === "HarnessRequest" && item.closing === null,
        ),
      ),
  ],
  [
    "the request closed with the user's Allow, and nothing else answered it",
    requestsOf(result).every(
      (item) =>
        item.closing === "completed" &&
        item.content._tag === "HarnessRequest" &&
        item.content.request.answer?._tag === "Allow",
    ),
  ],
  ["the file was written into the working folder", result.inWorkingFolder.includes("notes.txt")],
  completedTurn(result),
  ...processChecks(result),
];

export const planChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const requests = requestsOf(result);
  const approval = requests.find(
    (item) =>
      item.content._tag === "HarnessRequest" && item.content.request._tag === "PlanApproval",
  );
  const intoProject = (asked: string) =>
    result.workingFolder.some((path) => asked.startsWith(path));
  return [
    ...streamChecks(result),
    [
      "Claude Code presented its plan as a plan approval, with the plan in it, and asked nothing else",
      approval !== undefined &&
        requests.length === 1 &&
        approval.content._tag === "HarnessRequest" &&
        approval.content.request._tag === "PlanApproval" &&
        approval.content.request.plan.trim().length > 0,
    ],
    [
      "the plan approval closed as completed with the user's Approve",
      approval?.closing === "completed" &&
        approval.content._tag === "HarnessRequest" &&
        approval.content.request.answer?._tag === "Approve",
    ],
    [
      "the Project was still empty when the user approved the plan",
      result.inWorkingFolderAtReplies.length === 1 &&
        result.inWorkingFolderAtReplies.every((held) => held.length === 0),
    ],
    [
      "no Write tool call went into the Project before the plan approval opened",
      writesOf(result).every(
        ({ call, item }) => item.position > (approval?.position ?? 0) || !intoProject(call.asked),
      ),
    ],
    [
      "after the approval, the file was written into the working folder",
      result.inWorkingFolder.includes("notes.txt"),
    ],
    ["Plan is off in the Session afterwards", result.settingsAfter?.plan === false],
    completedTurn(result),
    ...processChecks(result),
  ];
};

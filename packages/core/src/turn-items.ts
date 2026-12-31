import type { ItemReported } from "./harness-contract.ts";
import type { ItemWrite } from "./session-records/changes.ts";
import type { HarnessRequest, ItemContent, PlanApproval, SessionItemId } from "./shapes.ts";

const isPlanApproval = (
  content: ItemContent,
): content is HarnessRequest & { readonly request: PlanApproval } =>
  content._tag === "HarnessRequest" && content.request._tag === "PlanApproval";

/** Whether the Harness reports a plan approval closed with the user's Approve. */
export const approvesPlan = (report: ItemReported): boolean =>
  report.closing === "completed" &&
  isPlanApproval(report.content) &&
  report.content.request.answer?._tag === "Approve";

export const isOpenRequest = (item: ItemWrite) =>
  item.content._tag === "HarnessRequest" && item.closing === null;

/** Whether the item is a Harness Request that holds the user's answer. */
export const isAnsweredRequest = (item: ItemWrite) =>
  item.content._tag === "HarnessRequest" &&
  item.closing !== null &&
  item.content.request.answer !== null;

const isTask = (item: ItemWrite) => item.content._tag === "BackgroundTask";

export const toolCallOfTask = (item: ItemWrite): SessionItemId | null =>
  item.content._tag === "BackgroundTask" ? item.content.toolCall : null;

export const isWorkOfSubagentStartedBy = (
  calls: ReadonlySet<SessionItemId>,
  item: ItemWrite,
  items: ReadonlyMap<SessionItemId, ItemWrite>,
): boolean => {
  const passed = new Set<SessionItemId>();
  for (let subagent = item.subagent; subagent !== null;) {
    if (calls.has(subagent.id)) {
      return true;
    }
    if (passed.has(subagent.id)) {
      return false;
    }
    passed.add(subagent.id);
    subagent = items.get(subagent.id)?.subagent ?? null;
  }
  return false;
};

/**
 * Whether a Session Item is a Background Task, or work of a subagent of one open in `items` now; of the
 * `tasks` alone where they are named.
 */
export const isTaskOrItsWork = (
  items: ReadonlyMap<SessionItemId, ItemWrite>,
  tasks?: ReadonlySet<SessionItemId>,
) => {
  const isSelectedTask = (item: ItemWrite) => isTask(item) && tasks?.has(item.id) !== false;
  const calls = new Set(
    [...items.values()].flatMap((item) => {
      const call = item.closing === null && isSelectedTask(item) ? toolCallOfTask(item) : null;
      return call === null ? [] : [call];
    }),
  );
  return (item: ItemWrite): boolean =>
    isSelectedTask(item) || isWorkOfSubagentStartedBy(calls, item, items);
};

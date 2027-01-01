import type { ItemReported } from "./harness-contract.ts";
import type { ItemWrite } from "./session-records/changes.ts";
import type { HarnessRequest, ItemContent, PlanApproval, SessionItemId } from "./shapes.ts";

const isPlanApproval = (
  content: ItemContent,
): content is HarnessRequest & { readonly request: PlanApproval } =>
  content._tag === "HarnessRequest" && content.request._tag === "PlanApproval";

export const approvesPlan = (report: ItemReported): boolean =>
  report.closing === "completed" &&
  isPlanApproval(report.content) &&
  report.content.request.answer?._tag === "Approve";

export const isOpenRequest = (item: ItemWrite) =>
  item.content._tag === "HarnessRequest" && item.closing === null;

export const isAnsweredRequest = (item: ItemWrite) =>
  item.content._tag === "HarnessRequest" &&
  item.closing !== null &&
  item.content.request.answer !== null;

const isTask = (item: ItemWrite) => item.content._tag === "BackgroundTask";

export const toolCallOfTask = (item: ItemWrite): SessionItemId | null =>
  item.content._tag === "BackgroundTask" ? item.content.toolCall : null;

const taskItIsWorkOf = (
  item: ItemWrite,
  items: ReadonlyMap<SessionItemId, ItemWrite>,
  openTasksByCall: ReadonlyMap<SessionItemId, ItemWrite>,
): ItemWrite | undefined => {
  const passed = new Set<SessionItemId>();
  for (let subagent = item.subagent; subagent !== null && !passed.has(subagent.id);) {
    const task = openTasksByCall.get(subagent.id);
    if (task !== undefined) {
      return task;
    }
    passed.add(subagent.id);
    subagent = items.get(subagent.id)?.subagent ?? null;
  }
  return undefined;
};

export const isTaskOrItsWork = (
  items: ReadonlyMap<SessionItemId, ItemWrite>,
  tasks?: ReadonlySet<SessionItemId>,
) => {
  const openTasksByCall = new Map(
    [...items.values()].flatMap((item) => {
      const call = item.closing === null ? toolCallOfTask(item) : null;
      return call === null ? [] : [[call, item] as const];
    }),
  );
  return (item: ItemWrite): boolean => {
    const task = isTask(item) ? item : taskItIsWorkOf(item, items, openTasksByCall);
    return task !== undefined && tasks?.has(task.id) !== false;
  };
};

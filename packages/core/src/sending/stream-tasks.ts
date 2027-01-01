import { Effect } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";
import type { StartedTurn, TaskClosing } from "../started-turn.ts";

export interface SubagentOfTask {
  readonly task: SessionItemId;
  readonly holder: StartedTurn;
}

export interface StreamTasks {
  /** Its open Background Tasks, each with the Turn that started it, which holds it. */
  readonly tasks: Map<SessionItemId, StartedTurn>;
  /** Its open Background Tasks whose stop the user asked for, which is handed over once for each. */
  readonly stopsAsked: Set<SessionItemId>;
  /**
   * The subagents of its Background Tasks, and their own subagents, by the Session Item of the
   * tool call that started each: the task, and the Turn that holds it, into which what a
   * subagent reports is saved, whenever it arrives.
   */
  readonly subagents: Map<SessionItemId, SubagentOfTask>;
  /**
   * Each subagent the Harness reported work of, by the Session Item of the tool call that
   * started it, with its parent's, or null for one the main agent started.
   */
  readonly parents: Map<SessionItemId, SessionItemId | null>;
}

export const taskOfSubagent = (
  stream: StreamTasks,
  subagent: ItemReported["subagent"],
): SubagentOfTask | undefined => {
  const passed = new Set<SessionItemId>();
  for (
    let at = subagent === null ? null : subagent.id;
    at !== null && !passed.has(at);
    at = stream.parents.get(at) ?? null
  ) {
    passed.add(at);
    const ofTask = stream.subagents.get(at);
    if (ofTask !== undefined) {
      return ofTask;
    }
  }
  return undefined;
};

const toolCallOf = (task: ItemReported): SessionItemId | null =>
  task.content._tag === "BackgroundTask" ? task.content.toolCall : null;

// A Harness can wake a subagent after its end, which then runs again as the same task, so the Turn
// that held the task before still does (#120).
export const holderOfTask = (stream: StreamTasks, task: ItemReported): StartedTurn | undefined => {
  const call = toolCallOf(task);
  const startedByCall = call === null ? undefined : stream.subagents.get(call);
  return (
    stream.tasks.get(task.id) ??
    (startedByCall?.task === task.id ? startedByCall.holder : undefined)
  );
};

export const noteHolder = (
  stream: StreamTasks,
  task: ItemReported,
  holder: StartedTurn | undefined,
): void => {
  if (holder !== undefined && task.closing === null) {
    stream.tasks.set(task.id, holder);
  } else {
    stream.tasks.delete(task.id);
    stream.stopsAsked.delete(task.id);
  }
  const call = toolCallOf(task);
  if (holder !== undefined && call !== null) {
    stream.subagents.set(call, { task: task.id, holder });
  }
};

export const taskOfSubagentNoted = (
  stream: StreamTasks,
  report: ItemReported,
  withTasks: boolean,
): SubagentOfTask | undefined => {
  if (report.subagent !== null) {
    stream.parents.set(report.subagent.id, report.subagent.parent);
  }
  return withTasks ? taskOfSubagent(stream, report.subagent) : undefined;
};

export const opensARequestOfAnEndedTask = (
  stream: StreamTasks,
  report: ItemReported,
  ofTask: SubagentOfTask,
): boolean =>
  report.content._tag === "HarnessRequest" &&
  report.closing === null &&
  !stream.tasks.has(ofTask.task);

export const closeOpenTasks = (
  stream: StreamTasks & { readonly stoppedByUser: boolean },
  cutByHost: boolean,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const { stoppedByUser, stopsAsked, tasks } = stream;
    const closing: TaskClosing = stoppedByUser || cutByHost ? "interrupted" : "cancelled";
    const closes = new Set(
      [...tasks.keys()].filter((task) => stoppedByUser || !cutByHost || stopsAsked.has(task)),
    );
    const holders = new Set(
      [...tasks].flatMap(([task, holder]) => (closes.has(task) ? holder : [])),
    );
    tasks.clear();
    stopsAsked.clear();
    stream.subagents.clear();
    stream.parents.clear();
    return Effect.forEach(holders, (holder) => holder.closeTasks(closing, closes), {
      discard: true,
    });
  });

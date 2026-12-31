import { Effect } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";
import type { StartedTurn, TaskClosing } from "../started-turn.ts";

export interface SubagentOfTask {
  readonly task: SessionItemId;
  readonly holder: StartedTurn;
}

/** A stream's open Background Tasks and their subagents, as Sending holds them. */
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

/**
 * The Background Task whose subagent made the Session Item, with the Turn that holds it, by the
 * tool call that started that subagent or one of its parents; undefined for an item of the main
 * agent and of a subagent no Background Task started. Read under the permit of `taking`.
 */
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
  const call = task.content._tag === "BackgroundTask" ? task.content.toolCall : null;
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

export const savedInTheTaskTurn = (
  report: ItemReported,
  { holder }: SubagentOfTask,
): Effect.Effect<Effect.Effect<void>> => {
  const saved = Effect.uninterruptible(Effect.andThen(holder.take(report), holder.save));
  return report.content._tag === "HarnessRequest"
    ? Effect.as(saved, Effect.void)
    : Effect.succeed(saved);
};

export const opensARequestOfAnEndedTask = (
  stream: StreamTasks,
  report: ItemReported,
  ofTask: SubagentOfTask,
): boolean =>
  report.content._tag === "HarnessRequest" &&
  report.closing === null &&
  !stream.tasks.has(ofTask.task);

/**
 * Takes the stream's open Background Tasks off it, after which what they report is passed over,
 * and closes them as `closing` says, with their subagents' open Session Items and Harness Requests;
 * while the Host stops, they stay open for its next start. Run under the permit of `taking`.
 */
export const closeOpenTasks = (
  stream: StreamTasks,
  closing: TaskClosing,
  hostStops: boolean,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const holders = new Set(stream.tasks.values());
    stream.tasks.clear();
    stream.stopsAsked.clear();
    stream.subagents.clear();
    stream.parents.clear();
    return hostStops
      ? Effect.void
      : Effect.forEach(holders, (holder) => holder.closeTasks(closing), { discard: true });
  });

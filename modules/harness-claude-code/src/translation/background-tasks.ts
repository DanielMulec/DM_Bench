import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, SubagentOfItem } from "@dm-bench/core/host";
import { BackgroundTask } from "@dm-bench/core/shapes";
import type { BackgroundTaskKind, ItemClosing, SessionItemId } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";

import { itemReported, taskItemId } from "./items.ts";
import type { ToolCalls } from "./tool-calls.ts";

const TaskStarted = Schema.Struct({
  subtype: Schema.Literal("task_started"),
  task_id: Schema.String,
  run_id: Schema.optional(Schema.String),
  tool_use_id: Schema.optional(Schema.String),
  description: Schema.String,
  is_backgrounded: Schema.optional(Schema.Boolean),
  task_type: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  ambient: Schema.optional(Schema.Boolean),
});
const TaskUpdated = Schema.Struct({
  subtype: Schema.Literal("task_updated"),
  task_id: Schema.String,
  patch: Schema.Struct({ is_backgrounded: Schema.optional(Schema.Boolean) }),
});
const TaskProgress = Schema.Struct({
  subtype: Schema.Literal("task_progress"),
  task_id: Schema.String,
  description: Schema.String,
  summary: Schema.optional(Schema.String),
});
const TaskNotification = Schema.Struct({
  subtype: Schema.Literal("task_notification"),
  task_id: Schema.String,
  status: Schema.Literals(["completed", "failed", "stopped"]),
  reason: Schema.optional(Schema.String),
  summary: Schema.String,
  duration_ms: Schema.optional(Schema.Finite),
  usage: Schema.optional(Schema.Struct({ duration_ms: Schema.Finite })),
});
const LiveTasks = Schema.Struct({
  subtype: Schema.Literal("background_tasks_changed"),
  tasks: Schema.Array(
    Schema.Struct({ task_id: Schema.String, ambient: Schema.optional(Schema.Boolean) }),
  ),
});
const TaskMessage = Schema.Union([
  TaskStarted,
  TaskUpdated,
  TaskProgress,
  TaskNotification,
  LiveTasks,
]);
const decodeTaskMessage = Schema.decodeUnknownOption(TaskMessage);

const taskSubtypes: ReadonlySet<string> = new Set(
  [TaskStarted, TaskUpdated, TaskProgress, TaskNotification, LiveTasks].map(
    (shape) => shape.fields.subtype.literal,
  ),
);

/** Whether a message of Claude Code's is one about its tasks. */
export const isTaskMessage = (message: SDKMessage): boolean =>
  message.type === "system" && taskSubtypes.has(message.subtype);

/** A task of Claude Code's as this stream saw it start. */
interface SeenTask {
  readonly id: SessionItemId;
  /** Whether it runs in the background, where it was started or moved to. */
  background: boolean;
  content: BackgroundTask;
}

const closingOf = (status: typeof TaskNotification.Type.status): ItemClosing => {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
      return "interrupted";
  }
};

const askedLength = 200;

// Claude Code gives a command and a watch the one type `local_bash`, so the tool call that
// started a task tells them apart (Agent SDK 0.3.357: `sdk.d.ts:7643`, `sdk-tools.d.ts:2950`,
// `sdk-tools.d.ts:4366`; #63).
const kindOf = (taskType: string | undefined, tool: string): BackgroundTaskKind | null => {
  switch (taskType) {
    case "local_bash":
      return tool === "Bash" ? "command" : tool === "Monitor" ? "watch" : null;
    case "local_agent":
      return tool === "Agent" || tool === "Task" ? "subagent" : null;
    case "local_workflow":
      return tool === "Workflow" ? "workflowRun" : null;
    default:
      return null;
  }
};

// Claude Code tells whether a task started in the background for a command and a subagent
// alone (`is_backgrounded`, `sdk.d.ts:7631`); a Monitor call and a Workflow call return as their
// task starts (`sdk-tools.d.ts:4322`, `sdk-tools.d.ts:4366`; #63).
const backgroundFromStart = (kind: BackgroundTaskKind, told: boolean | undefined): boolean =>
  kind === "watch" || kind === "workflowRun" || told === true;

const changed = (
  task: BackgroundTask,
  change: Pick<BackgroundTask, "activity" | "endLine" | "ranForMillis">,
): BackgroundTask =>
  new BackgroundTask({
    kind: task.kind,
    title: task.title,
    asked: task.asked,
    toolCall: task.toolCall,
    startedAt: task.startedAt,
    ...change,
  });

/**
 * Claude Code's tasks along one stream, read into Background Tasks, and whether the stream is to
 * be held for them. Only work in the background counts, which the main agent started; Claude
 * Code names a command and a watch alike, and the tool call that started a task tells them apart
 * (#63). Claude Code's set of live tasks, which each of its messages for it replaces
 * (`background_tasks_changed`, Agent SDK 0.3.357), holds the stream; a task it marks as no
 * activity of its own (`ambient`) holds nothing and is not reported. Claude Code may start a
 * Turn of its own for the notice of each task that left that set, one after another, also for
 * two that ended in the same moment (`background-watch-and-commands.jsonl`): each such notice
 * holds the stream while a Turn runs, and once none runs and no task is live, for one wait, for
 * the Turn it opens, until a Turn begins or the wait is over. A Turn Claude Code starts answers
 * one notice; a Turn of the user's answers them all, as the tasks that ended before it open
 * none. A message about tasks that is not of the shape read here is passed over whole. A task's
 * start is the time `now` tells as its start is read.
 */
export class BackgroundTasks {
  readonly #toolCalls: ToolCalls;
  readonly #now: () => number;
  readonly #seen = new Map<string, SeenTask>();
  readonly #subagentsInBackground = new Set<SessionItemId>();
  readonly #runs = new Map<string, SessionItemId>();
  readonly #ambient = new Set<string>();
  #live: ReadonlySet<string> = new Set();
  #noticesOwed = 0;
  #turnRuns = true;
  #waits = 0;
  #waiting: number | null = null;
  #waitToTime: number | null = null;
  #held = false;
  #released = false;
  readonly #endedSinceTurnBegan: Array<SessionItemId> = [];

  constructor(toolCalls: ToolCalls, now: () => number) {
    this.#toolCalls = toolCalls;
    this.#now = now;
  }

  /** Claude Code's id of the task in the background reported under `id`, while it runs. */
  taskIdOf(id: SessionItemId): string | undefined {
    return [...this.#seen].find(([, seen]) => seen.id === id && seen.background)?.[0];
  }

  /**
   * Whether a subagent in the background made what Claude Code reported of `subagent`, also
   * through a subagent of its own.
   */
  inBackground(subagent: SubagentOfItem | null): boolean {
    const passed = new Set<SessionItemId>();
    for (let at = subagent; at !== null && at !== undefined && !passed.has(at.id);) {
      if (this.#subagentsInBackground.has(at.id)) {
        return true;
      }
      passed.add(at.id);
      at = this.#toolCalls.subagentOfCall(at.id) ?? null;
    }
    return false;
  }

  /** The Background Task of the run of a task of Claude Code's, by Claude Code's id of the run. */
  ofRun(runId: string): SessionItemId | undefined {
    return this.#runs.get(runId);
  }

  /** The reports of one message of Claude Code's about its tasks. */
  read(message: SDKMessage, conversation: string): ReadonlyArray<HarnessReport> {
    const decoded = decodeTaskMessage(message);
    if (Option.isNone(decoded)) {
      return [];
    }
    const task = decoded.value;
    switch (task.subtype) {
      case "task_started":
        return this.#started(task, conversation);
      case "task_updated":
        return this.#updated(task);
      case "task_progress":
        return this.#progressed(task);
      case "task_notification":
        return this.#notified(task);
      case "background_tasks_changed":
        return this.#liveChanged(task);
    }
  }

  #started(message: typeof TaskStarted.Type, conversation: string): ReadonlyArray<HarnessReport> {
    const call =
      message.tool_use_id === undefined ? undefined : this.#toolCalls.get(message.tool_use_id);
    const kind = call === undefined ? null : kindOf(message.task_type, call.call.tool);
    if (
      message.ambient === true ||
      this.#ambient.has(message.task_id) ||
      call === undefined ||
      kind === null ||
      call.subagent !== null
    ) {
      return [];
    }
    const id = taskItemId(conversation, message.task_id);
    if (message.run_id !== undefined) {
      this.#runs.set(message.run_id, id);
    }
    this.#seen.set(message.task_id, {
      id,
      background: backgroundFromStart(kind, message.is_backgrounded),
      content: new BackgroundTask({
        kind,
        title: message.description,
        asked: (kind === "subagent" ? (message.prompt ?? call.call.asked) : call.call.asked).slice(
          0,
          askedLength,
        ),
        toolCall: call.id,
        activity: null,
        endLine: null,
        ranForMillis: null,
        startedAt: DateTime.makeUnsafe(this.#now()),
      }),
    });
    return this.#reported(message.task_id, null);
  }

  #updated(message: typeof TaskUpdated.Type): ReadonlyArray<HarnessReport> {
    const seen = this.#seen.get(message.task_id);
    if (seen === undefined || seen.background || message.patch.is_backgrounded !== true) {
      return [];
    }
    seen.background = true;
    return this.#reported(message.task_id, null);
  }

  #progressed(message: typeof TaskProgress.Type): ReadonlyArray<HarnessReport> {
    const seen = this.#seen.get(message.task_id);
    if (seen === undefined) {
      return [];
    }
    const summary = message.summary === seen.content.title ? undefined : message.summary;
    seen.content = changed(seen.content, {
      activity: summary ?? message.description,
      endLine: seen.content.endLine,
      ranForMillis: seen.content.ranForMillis,
    });
    return this.#reported(message.task_id, null);
  }

  #notified(message: typeof TaskNotification.Type): ReadonlyArray<HarnessReport> {
    const seen = this.#seen.get(message.task_id);
    if (seen === undefined || message.reason === "unfinished_at_resume") {
      return [];
    }
    seen.content = changed(seen.content, {
      activity: seen.content.activity,
      endLine: message.summary.trim().length > 0 ? message.summary : null,
      ranForMillis: message.duration_ms ?? message.usage?.duration_ms ?? null,
    });
    const reports = this.#reported(message.task_id, closingOf(message.status));
    this.#seen.delete(message.task_id);
    if (reports.length > 0) {
      this.#endedSinceTurnBegan.push(seen.id);
    }
    return reports;
  }

  #reported(taskId: string, closing: ItemClosing | null): ReadonlyArray<HarnessReport> {
    const seen = this.#seen.get(taskId);
    const call = seen?.content.kind === "subagent" ? seen.content.toolCall : null;
    if (seen?.background === true && call !== null) {
      this.#subagentsInBackground.add(call);
    }
    return seen?.background === true
      ? [itemReported(seen.id, taskId, null, seen.content, closing)]
      : [];
  }

  #liveChanged(message: typeof LiveTasks.Type): ReadonlyArray<HarnessReport> {
    const before = this.#live;
    for (const task of message.tasks) {
      if (task.ambient === true) {
        this.#ambient.add(task.task_id);
      } else {
        this.#ambient.delete(task.task_id);
      }
    }
    this.#live = new Set(
      message.tasks.flatMap((task) => (task.ambient === true ? [] : [task.task_id])),
    );
    this.#noticesOwed += [...before].filter((task) => !this.#live.has(task)).length;
    this.#waitWhenQuiet();
    return this.#heldNow();
  }

  #waitWhenQuiet(): void {
    if (
      !this.#turnRuns &&
      this.#live.size === 0 &&
      this.#noticesOwed > 0 &&
      this.#waiting === null
    ) {
      this.#waits += 1;
      this.#waiting = this.#waits;
      this.#waitToTime = this.#waits;
    }
  }

  /** The wait that began since this was asked last, to be timed, or null when none did. */
  takeWaitBegun(): number | null {
    const wait = this.#waitToTime;
    this.#waitToTime = null;
    return wait;
  }

  /**
   * Ends the wait, as a Turn begins: one Claude Code started answers one notice owed, and one of
   * the user's every notice, as the tasks that ended before it open none.
   */
  turnBegan(by: "user" | "harness"): ReadonlyArray<HarnessReport> {
    this.#waiting = null;
    this.#turnRuns = true;
    this.#noticesOwed = by === "harness" ? Math.max(0, this.#noticesOwed - 1) : 0;
    this.#endedSinceTurnBegan.length = 0;
    return this.#heldNow();
  }

  /**
   * Notes that the Turn ended: a wait begins while a notice is owed and no task is live. The
   * stream stays held as it was, since an owed notice held it while the Turn ran.
   */
  turnEnded(): void {
    this.#turnRuns = false;
    this.#waitWhenQuiet();
  }

  /** Ends the wait numbered `wait`, once its time is up, unless it has ended, and every notice owed. */
  waitOver(wait: number): ReadonlyArray<HarnessReport> {
    if (this.#waiting === wait) {
      this.#waiting = null;
      this.#noticesOwed = 0;
    }
    return this.#heldNow();
  }

  /** Holds the stream no longer, whatever runs, as once Claude Code's query has ended. */
  release(): ReadonlyArray<HarnessReport> {
    this.#released = true;
    return this.#heldNow();
  }

  /**
   * The Background Task that opened the Turn Claude Code starts by itself now: the one task that
   * ended since the last Turn began, or null when none or more than one did, since Claude Code's
   * start of the Turn does not tell which.
   */
  opener(): SessionItemId | null {
    const [only, ...others] = this.#endedSinceTurnBegan;
    return only !== undefined && others.length === 0 ? only : null;
  }

  #heldNow(): ReadonlyArray<HarnessReport> {
    const held =
      !this.#released &&
      (this.#live.size > 0 ||
        (this.#noticesOwed > 0 && (this.#turnRuns || this.#waiting !== null)));
    if (held === this.#held) {
      return [];
    }
    this.#held = held;
    return [{ _tag: "StreamHeld", held }];
  }
}

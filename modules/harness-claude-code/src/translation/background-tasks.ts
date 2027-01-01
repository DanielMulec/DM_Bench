import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, SubagentOfItem } from "@dm-bench/core/host";
import { BackgroundTask } from "@dm-bench/core/shapes";
import type { BackgroundTaskKind, ItemClosing, SessionItemId } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";

import { itemReported, taskItemId } from "./items.ts";
import { copyTaskAskedPrefix, taskKindOf } from "./task-tools.ts";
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
  parent_task_id: Schema.optional(Schema.String),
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
    Schema.Struct({
      task_id: Schema.String,
      ambient: Schema.optional(Schema.Boolean),
      parent_task_id: Schema.optional(Schema.String),
    }),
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

export const isTaskMessage = (message: SDKMessage): boolean =>
  message.type === "system" && taskSubtypes.has(message.subtype);

interface SeenTask {
  readonly id: SessionItemId;
  /** Whether it runs in the background, where it was started or moved to. */
  background: boolean;
  /** The subagent that started it, or null when the main agent did. */
  readonly owner: SubagentOfItem | null;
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

// Claude Code tells whether a task started in the background for a command and a subagent
// alone (`is_backgrounded`, `sdk.d.ts:7631`); a Monitor call and a Workflow call return as their
// task starts (`sdk-tools.d.ts:4322`, `sdk-tools.d.ts:4366`; #63).
const backgroundFromStart = (kind: BackgroundTaskKind, told: boolean | undefined): boolean =>
  kind === "watch" || kind === "workflowRun" || told === true;

// Claude Code starts no Turn of its own for the end of a subagent's command or watch, which it tells
// that subagent, and does for a subagent's subagent whose owner was stopped
// (`subagents-background-command.jsonl`, `subagents-tasks-of-each-kind.jsonl`; #120).
const isToldToItsSubagent = ({ content, owner }: SeenTask): boolean =>
  owner !== null && (content.kind === "command" || content.kind === "watch");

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

export class BackgroundTasks {
  readonly #toolCalls: ToolCalls;
  readonly #now: () => number;
  readonly #seen = new Map<string, SeenTask>();
  readonly #runs = new Map<string, SessionItemId>();
  readonly #callsOfSubagents = new Map<string, string>();
  readonly #promptsOfSubagents = new Map<string, string>();
  readonly #ownerIdsOnLiveList = new Map<string, string>();
  readonly #ambient = new Set<string>();
  #live: ReadonlySet<string> = new Set();
  readonly #notifiedWhileLive = new Set<string>();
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
      message.tool_use_id === undefined ? undefined : this.#toolCalls.known(message.tool_use_id);
    const starter = call?.taskStarter ?? null;
    const kind = starter === null ? null : taskKindOf(message.task_type, starter.tool);
    if (
      message.ambient === true ||
      this.#ambient.has(message.task_id) ||
      call === undefined ||
      starter === null ||
      kind === null
    ) {
      return [];
    }
    if (kind === "subagent" && message.tool_use_id !== undefined) {
      this.#callsOfSubagents.set(message.task_id, message.tool_use_id);
      // Claude Code tells the prompt as it starts a subagent, and not as it wakes it again
      // (`subagents-background-command.jsonl`; #120).
      if (message.prompt !== undefined) {
        this.#promptsOfSubagents.set(message.task_id, copyTaskAskedPrefix(message.prompt));
      }
    }
    const id = taskItemId(conversation, message.task_id);
    if (message.run_id !== undefined) {
      this.#runs.set(message.run_id, id);
    }
    this.#seen.set(message.task_id, {
      id,
      background: backgroundFromStart(kind, message.is_backgrounded),
      owner: this.#ownerNamed(message, conversation) ?? call.subagent,
      content: new BackgroundTask({
        kind,
        title: message.description,
        asked: this.#promptsOfSubagents.get(message.task_id) ?? starter.asked,
        toolCall: call.id,
        activity: null,
        endLine: null,
        ranForMillis: null,
        startedAt: DateTime.makeUnsafe(this.#now()),
      }),
    });
    return this.#reported(message.task_id, null);
  }

  #ownerNamed(
    { parent_task_id, task_id }: typeof TaskStarted.Type,
    conversation: string,
  ): SubagentOfItem | null {
    const [call] = [parent_task_id, this.#ownerIdsOnLiveList.get(task_id)].flatMap((named) =>
      named === undefined || named === task_id ? [] : (this.#callsOfSubagents.get(named) ?? []),
    );
    return call === undefined ? null : this.#toolCalls.subagentOf(call, conversation);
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
    if (seen === undefined) {
      return [];
    }
    if (message.reason === "unfinished_at_resume") {
      this.#seen.delete(message.task_id);
      return [];
    }
    if (this.#live.has(message.task_id)) {
      this.#notifiedWhileLive.add(message.task_id);
    }
    seen.content = changed(seen.content, {
      activity: seen.content.activity,
      endLine: message.summary.trim().length > 0 ? message.summary : null,
      ranForMillis: message.duration_ms ?? message.usage?.duration_ms ?? null,
    });
    const reports = this.#reported(message.task_id, closingOf(message.status));
    this.#seen.delete(message.task_id);
    if (reports.length > 0 && !isToldToItsSubagent(seen)) {
      this.#endedSinceTurnBegan.push(seen.id);
    }
    return reports;
  }

  #reported(taskId: string, closing: ItemClosing | null): ReadonlyArray<HarnessReport> {
    const seen = this.#seen.get(taskId);
    return seen?.background === true
      ? [itemReported(seen.id, taskId, seen.owner, seen.content, closing)]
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
      if (task.parent_task_id !== undefined) {
        this.#ownerIdsOnLiveList.set(task.task_id, task.parent_task_id);
      }
    }
    this.#live = new Set(
      message.tasks.flatMap((task) => (task.ambient === true ? [] : [task.task_id])),
    );
    for (const task of this.#notifiedWhileLive) {
      if (!this.#live.has(task)) {
        this.#notifiedWhileLive.delete(task);
      }
    }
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

  /**
   * Whether a Background Task is open, also before Claude Code's live list names it, or a task it
   * reports live runs, other than one it runs by itself or one whose end it already told.
   */
  get running(): boolean {
    return (
      [...this.#seen.values()].some((task) => task.background) ||
      [...this.#live].some((task) => !this.#notifiedWhileLive.has(task))
    );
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

  /** While the wait numbered `wait` is still the current one, ends it and every notice owed. */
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

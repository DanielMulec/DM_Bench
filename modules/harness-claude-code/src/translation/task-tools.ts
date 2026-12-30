import type { BackgroundTaskKind } from "@dm-bench/core/shapes";

// Claude Code gives a command and a watch the one type `local_bash`, so the tool call that
// started a task tells them apart (Agent SDK 0.3.357: `sdk.d.ts:7643`, `sdk-tools.d.ts:2950`,
// `sdk-tools.d.ts:4366`; #63).
const taskOfTool: ReadonlyMap<
  string,
  { readonly taskType: string; readonly kind: BackgroundTaskKind }
> = new Map([
  ["Bash", { taskType: "local_bash", kind: "command" }],
  ["Monitor", { taskType: "local_bash", kind: "watch" }],
  ["Agent", { taskType: "local_agent", kind: "subagent" }],
  ["Task", { taskType: "local_agent", kind: "subagent" }],
  ["Workflow", { taskType: "local_workflow", kind: "workflowRun" }],
]);

export const canStartATask = (tool: string): boolean => taskOfTool.has(tool);

/** The kind of a task of the type `taskType` that a call of `tool` started; null for no such task. */
export const taskKindOf = (
  taskType: string | undefined,
  tool: string,
): BackgroundTaskKind | null => {
  const task = taskOfTool.get(tool);
  return task !== undefined && task.taskType === taskType ? task.kind : null;
};

const taskAskedLength = 200;

/**
 * As much of what a task was asked as its Background Task shows, in a string of its own: a slice
 * keeps the whole text it was cut from (`SlicedString`,
 * https://github.com/nodejs/node/blob/v24.x/deps/v8/src/objects/string.h).
 */
export const copyTaskAskedPrefix = (asked: string): string =>
  Buffer.from(asked.slice(0, taskAskedLength), "utf16le").toString("utf16le");

import type { ItemReported, SubagentOfItem } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import { createHash } from "node:crypto";

// The same report of the Harness always lands on the same Session Item (ADR 0023).
const itemId = (...parts: ReadonlyArray<string>): SessionItemId =>
  SessionItemId.make(createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32));

const blockNamespaceFromBeforeThinking = "text";

/** A text or thinking block's Session Item: by the message and the block's place in it. */
export const blockItemId = (conversation: string, message: string, block: number): SessionItemId =>
  itemId(blockNamespaceFromBeforeThinking, conversation, message, String(block));

export const toolItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("tool", conversation, toolUseId);

export const todoListItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("todo", conversation, toolUseId);

export const requestItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("request", conversation, toolUseId);

/** A compaction's Session Item: by Claude Code's id of the boundary it wrote. */
export const compactionItemId = (conversation: string, boundary: string): SessionItemId =>
  itemId("compaction", conversation, boundary);

/** A Background Task's Session Item: by Claude Code's own id of the task. */
export const taskItemId = (conversation: string, taskId: string): SessionItemId =>
  itemId("task", conversation, taskId);

export const itemReported = (
  id: SessionItemId,
  rawId: string | null,
  subagent: SubagentOfItem | null,
  content: ItemReported["content"],
  closing: ItemReported["closing"],
): ItemReported => ({ _tag: "ItemReported", id, rawId, subagent, content, closing });

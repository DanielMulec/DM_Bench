import type { ItemReported, SubagentOfItem } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import { createHash } from "node:crypto";

/**
 * The id of a Session Item: computed from the Harness Conversation and what Claude Code names
 * for it, so that the same report always lands on the same Session Item (ADR 0023).
 */
const itemId = (...parts: ReadonlyArray<string>): SessionItemId =>
  SessionItemId.make(createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32));

/**
 * A text or thinking block's Session Item: by the message and the block's place in it. The
 * first part is "text" for every block, as it was before thinking had Session Items (#39), so
 * that the ids already saved stay the ones computed now (ADR 0023).
 */
export const blockItemId = (conversation: string, message: string, block: number): SessionItemId =>
  itemId("text", conversation, message, String(block));

export const toolItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("tool", conversation, toolUseId);

export const requestItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("request", conversation, toolUseId);

export const itemReported = (
  id: SessionItemId,
  rawId: string | null,
  subagent: SubagentOfItem | null,
  content: ItemReported["content"],
  closing: ItemReported["closing"],
): ItemReported => ({ _tag: "ItemReported", id, rawId, subagent, content, closing });

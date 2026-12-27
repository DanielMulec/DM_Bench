import type { SubagentOfItem } from "@dm-bench/core/host";
import type { SessionItemId, ToolCall } from "@dm-bench/core/shapes";

import { toolItemId } from "./items.ts";

/** A tool call as reported last: its Session Item, the call, and the subagent that made it. */
export interface OpenToolCall {
  readonly id: SessionItemId;
  readonly call: ToolCall;
  readonly subagent: SubagentOfItem | null;
}

/** Claude Code's tool calls of one Turn, by Claude Code's own id of each. */
export class ToolCalls {
  readonly #byToolUse = new Map<string, OpenToolCall>();
  readonly #waitingToBeRead = new Map<string, Array<() => void>>();

  get(toolUseId: string): OpenToolCall | undefined {
    return this.#byToolUse.get(toolUseId);
  }

  /** Notes a tool call read from Claude Code's message, and wakes who waits for it. */
  opened(toolUseId: string, open: OpenToolCall): void {
    this.#byToolUse.set(toolUseId, open);
    for (const read of this.#waitingToBeRead.get(toolUseId) ?? []) {
      read();
    }
    this.#waitingToBeRead.delete(toolUseId);
  }

  /** Notes the tool call as it is reported now, as with its result. */
  changed(toolUseId: string, open: OpenToolCall): void {
    this.#byToolUse.set(toolUseId, open);
  }

  /** Settles once the tool call `toolUseId` is opened. */
  read(toolUseId: string): Promise<void> {
    if (this.#byToolUse.has(toolUseId)) {
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#waitingToBeRead.set(toolUseId, [
      ...(this.#waitingToBeRead.get(toolUseId) ?? []),
      resolve,
    ]);
    return promise;
  }

  /**
   * The subagent a message comes from, by the tool call that started it; null for the main
   * agent. Its parent is the subagent that made that tool call.
   */
  subagentOf(toolUseId: string | null, conversation: string): SubagentOfItem | null {
    if (toolUseId === null) {
      return null;
    }
    const started = this.#byToolUse.get(toolUseId);
    return {
      id: started?.id ?? toolItemId(conversation, toolUseId),
      parent: started?.subagent?.id ?? null,
    };
  }
}

import type { SubagentOfItem } from "@dm-bench/core/host";
import { ToolCall } from "@dm-bench/core/shapes";
import type { SessionItemId } from "@dm-bench/core/shapes";

import { toolItemId } from "./items.ts";

/** A tool call as reported last: its Session Item, the call, and the subagent that made it. */
export interface ReportedToolCall {
  readonly id: SessionItemId;
  readonly call: ToolCall;
  readonly subagent: SubagentOfItem | null;
}

/** Claude Code's tool calls of one Turn, by Claude Code's own id of each. */
export class ToolCalls {
  readonly #byToolUse = new Map<string, ReportedToolCall>();
  readonly #waitingForRegistration = new Map<string, Array<() => void>>();

  get(toolUseId: string): ReportedToolCall | undefined {
    return this.#byToolUse.get(toolUseId);
  }

  /** Registers a tool call read from Claude Code's message, with no result yet. */
  register(
    toolUseId: string,
    started: Omit<ReportedToolCall, "call"> & Pick<ToolCall, "tool" | "asked">,
  ): ReportedToolCall {
    const reported: ReportedToolCall = {
      id: started.id,
      call: new ToolCall({
        tool: started.tool,
        asked: started.asked,
        result: null,
        refused: false,
      }),
      subagent: started.subagent,
    };
    this.#byToolUse.set(toolUseId, reported);
    for (const wake of this.#waitingForRegistration.get(toolUseId) ?? []) {
      wake();
    }
    this.#waitingForRegistration.delete(toolUseId);
    return reported;
  }

  /** Gives the registered tool call its result; undefined for a tool call never registered. */
  applyResult(
    toolUseId: string,
    outcome: Pick<ToolCall, "result" | "refused">,
  ): ReportedToolCall | undefined {
    const registered = this.#byToolUse.get(toolUseId);
    if (registered === undefined) {
      return undefined;
    }
    const reported: ReportedToolCall = {
      ...registered,
      call: new ToolCall({
        tool: registered.call.tool,
        asked: registered.call.asked,
        result: outcome.result,
        refused: outcome.refused,
      }),
    };
    this.#byToolUse.set(toolUseId, reported);
    return reported;
  }

  /** The subagent that made the tool call reported under `id`; undefined for one not registered. */
  subagentOfCall(id: SessionItemId): SubagentOfItem | null | undefined {
    return [...this.#byToolUse.values()].find((reported) => reported.id === id)?.subagent;
  }

  /** Settles once the tool call `toolUseId` is registered. */
  awaitRegistration(toolUseId: string): Promise<void> {
    if (this.#byToolUse.has(toolUseId)) {
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#waitingForRegistration.set(toolUseId, [
      ...(this.#waitingForRegistration.get(toolUseId) ?? []),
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

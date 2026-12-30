import type { SubagentOfItem } from "@dm-bench/core/host";
import { ToolCall } from "@dm-bench/core/shapes";
import type { SessionItemId } from "@dm-bench/core/shapes";

import { toolItemId } from "./items.ts";

/** A tool call as reported last. */
export interface ReportedToolCall {
  readonly id: SessionItemId;
  readonly call: ToolCall;
  readonly subagent: SubagentOfItem | null;
}

/** What is kept of a tool call for as long as its stream lasts. */
type KnownToolCall = Omit<ReportedToolCall, "call">;

/**
 * Claude Code's tool calls along one stream, by Claude Code's own id of each. A stream lasts as
 * long as its process, so what a call was asked is let go with its result, which is never kept.
 */
export class ToolCalls {
  readonly #known = new Map<string, KnownToolCall>();
  readonly #withoutResult = new Map<string, ToolCall>();
  readonly #waitingForRegistration = new Map<string, Array<() => void>>();

  /** A tool call registered on the stream, also after its result. */
  known(toolUseId: string): KnownToolCall | undefined {
    return this.#known.get(toolUseId);
  }

  /** A registered tool call that has no result yet, with what it was asked. */
  withoutResult(toolUseId: string): ReportedToolCall | undefined {
    const known = this.#known.get(toolUseId);
    const call = this.#withoutResult.get(toolUseId);
    return known === undefined || call === undefined ? undefined : { ...known, call };
  }

  /** Registers a tool call read from Claude Code's message, with no result yet. */
  register(
    toolUseId: string,
    started: Omit<ReportedToolCall, "call"> & Pick<ToolCall, "tool" | "asked">,
  ): ReportedToolCall {
    const known = { id: started.id, subagent: started.subagent };
    const call = new ToolCall({
      tool: started.tool,
      asked: started.asked,
      result: null,
      refused: false,
    });
    this.#known.set(toolUseId, known);
    this.#withoutResult.set(toolUseId, call);
    for (const wake of this.#waitingForRegistration.get(toolUseId) ?? []) {
      wake();
    }
    this.#waitingForRegistration.delete(toolUseId);
    return { ...known, call };
  }

  /** Gives the tool call its result; undefined for one never registered or that has a result. */
  applyResult(
    toolUseId: string,
    outcome: Pick<ToolCall, "result" | "refused">,
  ): ReportedToolCall | undefined {
    const registered = this.withoutResult(toolUseId);
    if (registered === undefined) {
      return undefined;
    }
    this.#withoutResult.delete(toolUseId);
    return {
      ...registered,
      call: new ToolCall({
        tool: registered.call.tool,
        asked: registered.call.asked,
        result: outcome.result,
        refused: outcome.refused,
      }),
    };
  }

  /** Settles once the tool call `toolUseId` is registered. */
  awaitRegistration(toolUseId: string): Promise<void> {
    if (this.#known.has(toolUseId)) {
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
    const started = this.#known.get(toolUseId);
    return {
      id: started?.id ?? toolItemId(conversation, toolUseId),
      parent: started?.subagent?.id ?? null,
    };
  }
}

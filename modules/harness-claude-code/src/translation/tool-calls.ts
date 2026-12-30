import type { SubagentOfItem } from "@dm-bench/core/host";
import { ToolCall } from "@dm-bench/core/shapes";
import type { SessionItemId } from "@dm-bench/core/shapes";

import { toolItemId } from "./items.ts";
import { canStartATask, taskAskedLength } from "./task-tools.ts";

/** A tool call as reported last. */
export interface ReportedToolCall {
  readonly id: SessionItemId;
  readonly call: ToolCall;
  readonly subagent: SubagentOfItem | null;
}

/** What is kept of a tool call for as long as its stream lasts. */
interface KnownToolCall extends Omit<ReportedToolCall, "call"> {
  /**
   * What a task's start needs of the call, which Claude Code may report after the call's result;
   * null for a tool that starts none.
   */
  readonly taskStarter: Pick<ToolCall, "tool" | "asked"> | null;
}

// A slice points to the whole string it was cut from, which is then kept with it (`SlicedString`,
// https://github.com/nodejs/node/blob/v24.x/deps/v8/src/objects/string.h).
const cutAnew = (text: string): string =>
  Buffer.from(text.slice(0, taskAskedLength), "utf16le").toString("utf16le");

/**
 * Claude Code's tool calls along one stream, by Claude Code's own id of each. A stream lasts as
 * long as its process, so what a call was asked in full is let go with its result, which is never
 * kept.
 */
export class ToolCalls {
  readonly #known = new Map<string, KnownToolCall>();
  readonly #withoutResult = new Map<string, ToolCall>();
  readonly #waitingForRegistration = new Map<string, Array<() => void>>();

  /** A tool call registered on the stream, also after its result. */
  known(toolUseId: string): KnownToolCall | undefined {
    return this.#known.get(toolUseId);
  }

  /** Registers a tool call read from Claude Code's message, with no result yet. */
  register(
    toolUseId: string,
    started: Omit<ReportedToolCall, "call"> & Pick<ToolCall, "tool" | "asked">,
  ): ReportedToolCall {
    const { asked, id, subagent, tool } = started;
    const call = new ToolCall({
      tool,
      asked,
      result: null,
      refused: false,
    });
    this.#known.set(toolUseId, {
      id,
      subagent,
      taskStarter: canStartATask(tool) ? { tool, asked: cutAnew(asked) } : null,
    });
    this.#withoutResult.set(toolUseId, call);
    for (const wake of this.#waitingForRegistration.get(toolUseId) ?? []) {
      wake();
    }
    this.#waitingForRegistration.delete(toolUseId);
    return { id, subagent, call };
  }

  /** Gives the tool call its result; undefined for one never registered or that has a result. */
  applyResult(
    toolUseId: string,
    outcome: Pick<ToolCall, "result" | "refused">,
  ): ReportedToolCall | undefined {
    const known = this.#known.get(toolUseId);
    const call = this.#withoutResult.get(toolUseId);
    if (known === undefined || call === undefined) {
      return undefined;
    }
    this.#withoutResult.delete(toolUseId);
    return {
      id: known.id,
      subagent: known.subagent,
      call: new ToolCall({
        tool: call.tool,
        asked: call.asked,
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

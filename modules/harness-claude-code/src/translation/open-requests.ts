import type { ItemReported, SubagentOfItem } from "@dm-bench/core/host";
import { HarnessRequest, Permission } from "@dm-bench/core/shapes";
import type { RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";

import { fileChangeOf } from "../file-change.ts";
import { permissionDetailOf } from "../permission-detail.ts";
import { answeredRequest, askedOf, presentOrNull, userRequestOf } from "./asked-requests.ts";
import type { AskedRequest, ToolAsk } from "./asked-requests.ts";
import { itemReported, requestItemId, toolItemId } from "./items.ts";
import type { ToolCalls } from "./tool-calls.ts";

// A question asked as a permission offers no standing rule: T3 Code answers an `AskUserQuestion`
// ask with its answers alone, never a rule (#97,
// `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:15528-15593`).
const askUserQuestion = "AskUserQuestion";

interface OpenRequest {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly request: AskedRequest;
  readonly subagent: SubagentOfItem | null;
}

/** The Harness Requests of Claude Code's asks, by the tool call each asks about. */
export class OpenRequests {
  readonly #toolCalls: ToolCalls;
  readonly #open = new Map<string, OpenRequest>();
  readonly #refused = new Set<string>();
  readonly #givenUp = new Set<string>();

  constructor(toolCalls: ToolCalls) {
    this.#toolCalls = toolCalls;
  }

  /** Whether the user refused the tool call `toolUseId` through its request. */
  refused(toolUseId: string): boolean {
    return this.#refused.has(toolUseId);
  }

  /** Whether Claude Code gave up the request about the tool call `toolUseId`. */
  givenUp(toolUseId: string): boolean {
    return this.#givenUp.has(toolUseId);
  }

  /** Opens the Harness Request for the ask, as `Translation.requestOpened` says. */
  opened(
    ask: ToolAsk,
    conversation: string,
  ): { readonly item: ItemReported; readonly request: AskedRequest } {
    const call = this.#toolCalls.known(ask.toolUseID);
    const toolCall = call?.id ?? toolItemId(conversation, ask.toolUseID);
    const request =
      userRequestOf(ask, toolCall) ??
      new Permission({
        tool: ask.tool,
        asked: askedOf(ask.input),
        detail: permissionDetailOf(ask.tool, ask.input),
        change: fileChangeOf(ask.tool, ask.input),
        toolCall,
        sentence: presentOrNull(ask.title),
        reason: presentOrNull(ask.decisionReason),
        blockedPath: presentOrNull(ask.blockedPath),
        offersAllowForSession: ask.standingRuleAllowed && ask.tool !== askUserQuestion,
        answer: null,
      });
    const open: OpenRequest = {
      id: requestItemId(conversation, ask.toolUseID),
      rawId: presentOrNull(ask.requestId),
      request,
      subagent: call?.subagent ?? null,
    };
    this.#open.set(ask.toolUseID, open);
    return { item: itemOf(open, null), request };
  }

  /** Closes the Harness Request about the tool call, as `Translation.requestClosed` says. */
  closed(toolUseId: string, answer: RequestAnswer | null): ItemReported | undefined {
    const open = this.#open.get(toolUseId);
    if (open === undefined) {
      return undefined;
    }
    this.#open.delete(toolUseId);
    if (answer?._tag === "Deny" || answer?._tag === "KeepPlanning") {
      this.#refused.add(toolUseId);
    }
    if (answer === null) {
      this.#givenUp.add(toolUseId);
    }
    return itemOf(
      { ...open, request: answeredRequest(open.request, answer) },
      answer === null ? "interrupted" : "completed",
    );
  }
}

const itemOf = (open: OpenRequest, closing: ItemReported["closing"]): ItemReported =>
  itemReported(
    open.id,
    open.rawId,
    open.subagent,
    new HarnessRequest({ request: open.request }),
    closing,
  );

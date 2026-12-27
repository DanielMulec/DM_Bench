import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, ItemReported, SubagentOfItem } from "@dm-bench/core/host";
import {
  ConversationGone,
  HarnessRequest,
  NotSignedIn,
  Permission,
  SessionItemId,
  ToolCall,
  UsageLimit,
} from "@dm-bench/core/shapes";
import type { RequestAnswer, StopReason } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";

import { fileChangeOf } from "./file-change.ts";
import { permissionDetailOf } from "./permission-detail.ts";
import { ResumePosition } from "./resume-position.ts";
import {
  answeredRequest,
  askedOf,
  presentOrNull,
  userRequestOf,
} from "./translation/asked-requests.ts";
import type { AskedRequest, ToolAsk } from "./translation/asked-requests.ts";
import { AssistantBlocks } from "./translation/assistant-blocks.ts";
import type { AssistantMessage } from "./translation/assistant-blocks.ts";
import { itemReported, requestItemId, toolItemId } from "./translation/items.ts";
import { ToolCalls } from "./translation/tool-calls.ts";
import { resultText, toolResultsOf } from "./translation/tool-results.ts";
import type { ToolResult, UserMessage } from "./translation/tool-results.ts";
import { usageOf } from "./translation/usage.ts";
import type { ResultMessage } from "./translation/usage.ts";

export type { AskedRequest, ToolAsk } from "./translation/asked-requests.ts";

type RateLimitEvent = Extract<SDKMessage, { type: "rate_limit_event" }>;

const decodeRejectedLimit = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Literal("rejected"), resetsAt: Schema.Finite }),
);

interface OpenRequest {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly request: AskedRequest;
  readonly subagent: SubagentOfItem | null;
}

/**
 * Reads Claude Code's messages of one Turn, whose user message has the id `messageId`, into the
 * reports of the Harness Contract: the answer's text, thinking and tool calls, of the main agent
 * and of its subagents, Claude Code's asks whether a tool may run, the user's messages Claude
 * Code took, when the Turn ends, and what stopped a Turn that failed. It passes over every
 * message it has no kind of Session Item for.
 */
export class Translation {
  readonly #messageId: string;
  #conversation = "";
  readonly #toolCalls = new ToolCalls();
  readonly #blocks = new AssistantBlocks(this.#toolCalls);
  readonly #refusedToolCalls = new Set<string>();
  readonly #openRequestsByToolUse = new Map<string, OpenRequest>();
  readonly #givenUpRequests = new Set<string>();
  #resumed: boolean;
  readonly #answeredBy = new Set<string>();
  #madeUpErrorWords: string | null = null;
  #signInFailed = false;
  #rejectedLimitResetsAt: DateTime.Utc | null = null;
  #stopped = false;
  readonly #untakenMessages = new Set<string>();
  #resultsGiven = 0;
  readonly #position = new ResumePosition();

  /** `resumed` tells whether the Turn resumed a Harness Conversation. */
  constructor(messageId: string, resumed: boolean) {
    this.#messageId = messageId;
    this.#resumed = resumed;
  }

  /** Notes that the Turn goes on in a new conversation, as one that resumed none. */
  startsAfresh(): void {
    this.#resumed = false;
  }

  /** Notes that the user stopped the Turn: the result that follows ends it as interrupted. */
  stopped(): void {
    this.#stopped = true;
  }

  /** Whether the user stopped the Turn. */
  get isStopped(): boolean {
    return this.#stopped;
  }

  /** Notes the user's message handed in while the Turn runs, under its id. */
  handedIn(id: string): void {
    this.#untakenMessages.add(id);
  }

  #refuse(toolUseId: string): void {
    this.#refusedToolCalls.add(toolUseId);
  }

  /**
   * Settles once Claude Code's message with the tool call `toolUseId` has been read: Claude
   * Code may ask about a tool call before its message is read.
   */
  toolCallRead(toolUseId: string): Promise<void> {
    return this.#toolCalls.read(toolUseId);
  }

  /**
   * Opens the Harness Request for what Claude Code asked about a tool, from the agent that
   * made the tool call it names: a question to the user, a plan approval, or a permission
   * about that tool call. What it was asked is read from the ask itself, since an Allow runs
   * the input of the ask.
   */
  requestOpened(ask: ToolAsk): { readonly item: ItemReported; readonly request: AskedRequest } {
    const call = this.#toolCalls.get(ask.toolUseID);
    const toolCall = call?.id ?? toolItemId(this.#conversation, ask.toolUseID);
    const asked = askedOf(ask.input);
    const request =
      userRequestOf(ask, toolCall) ??
      new Permission({
        tool: ask.tool,
        asked,
        detail: permissionDetailOf(ask.tool, ask.input),
        change: fileChangeOf(ask.tool, ask.input),
        toolCall,
        sentence: presentOrNull(ask.title),
        reason: presentOrNull(ask.decisionReason),
        blockedPath: presentOrNull(ask.blockedPath),
        answer: null,
      });
    const open: OpenRequest = {
      id: requestItemId(this.#conversation, ask.toolUseID),
      rawId: presentOrNull(ask.requestId),
      request,
      subagent: call?.subagent ?? null,
    };
    this.#openRequestsByToolUse.set(ask.toolUseID, open);
    return { item: this.#requestItem(open, null), request };
  }

  /**
   * Closes the Harness Request about the tool call `toolUseId`: completed with the user's
   * answer, or interrupted when Claude Code no longer waited for one. A Deny and Keep planning
   * refuse the call; a call whose request was given up did not finish.
   */
  requestClosed(toolUseId: string, answer: RequestAnswer | null): ItemReported | undefined {
    const open = this.#openRequestsByToolUse.get(toolUseId);
    if (open === undefined) {
      return undefined;
    }
    this.#openRequestsByToolUse.delete(toolUseId);
    if (answer?._tag === "Deny" || answer?._tag === "KeepPlanning") {
      this.#refuse(toolUseId);
    }
    if (answer === null) {
      this.#givenUpRequests.add(toolUseId);
    }
    return this.#requestItem(
      { ...open, request: answeredRequest(open.request, answer) },
      answer === null ? "interrupted" : "completed",
    );
  }

  #requestItem(open: OpenRequest, closing: ItemReported["closing"]): ItemReported {
    return itemReported(
      open.id,
      open.rawId,
      open.subagent,
      new HarnessRequest({ request: open.request }),
      closing,
    );
  }

  /**
   * The reports of one message of Claude Code's. Claude Code hands back a copy of each user
   * message it takes under the id it was handed in under, the Turn's first and each one handed
   * in while it runs; a message that gives no copy back, as one of blank text, it names as
   * consumed in its result. A tool's result comes back as a user message too. A message Claude
   * Code makes up for an error, such as a missing sign-in, is no answer: its words end the Turn,
   * with the result. Claude Code reports a stopped Turn as an error during its work, and can
   * give more than one result in a Turn: it goes on after a result to take a message handed in
   * that it had not taken.
   */
  read(message: SDKMessage): ReadonlyArray<HarnessReport> {
    switch (message.type) {
      case "system":
        return this.#system(message);
      case "user":
        this.#position.seen(message);
        return this.#user(message);
      case "stream_event":
        return message.parent_tool_use_id === null
          ? this.#blocks.streamed(message.event, this.#conversation)
          : [];
      case "assistant":
        this.#position.seen(message);
        return this.#assistant(message);
      case "result":
        return [
          ...this.#takenWithoutCopy(message),
          ...this.#position.settled(message.subtype === "success" && !message.is_error),
          this.#result(message),
        ];
      case "rate_limit_event":
        return this.#rateLimit(message);
      default:
        return [];
    }
  }

  #rateLimit(message: RateLimitEvent): ReadonlyArray<HarnessReport> {
    const info: unknown = message.rate_limit_info;
    const rejected = Option.flatMap(decodeRejectedLimit(info), ({ resetsAt }) =>
      DateTime.make(resetsAt * 1000),
    );
    this.#rejectedLimitResetsAt = Option.getOrElse(rejected, () => this.#rejectedLimitResetsAt);
    return [];
  }

  #system(message: Extract<SDKMessage, { type: "system" }>): ReadonlyArray<HarnessReport> {
    if (message.subtype === "init") {
      this.#conversation = message.session_id;
      this.#position.named(message.session_id);
    }
    return [];
  }

  #user(message: UserMessage): ReadonlyArray<HarnessReport> {
    if ("isReplay" in message && message.isReplay) {
      const id = message.uuid;
      if (id === undefined || (id !== this.#messageId && !this.#untakenMessages.delete(id))) {
        return [];
      }
      return [{ _tag: "MessageTaken", id: SessionItemId.make(id), rawId: id }];
    }
    return toolResultsOf(message).flatMap((result) => this.#toolResult(result));
  }

  #toolResult(result: ToolResult): ReadonlyArray<HarnessReport> {
    const open = this.#toolCalls.get(result.toolUseId);
    if (open === undefined) {
      return [];
    }
    const refused = this.#refusedToolCalls.has(result.toolUseId);
    const call = new ToolCall({
      tool: open.call.tool,
      asked: open.call.asked,
      result: resultText(result.content),
      refused,
    });
    this.#toolCalls.changed(result.toolUseId, { ...open, call });
    const cutShortByStop = result.failed && this.#stopped;
    const closing =
      this.#givenUpRequests.has(result.toolUseId) || cutShortByStop
        ? "interrupted"
        : result.failed
          ? "failed"
          : "completed";
    return [itemReported(open.id, result.toolUseId, open.subagent, call, closing)];
  }

  #assistant(message: AssistantMessage): ReadonlyArray<HarnessReport> {
    if (message.error !== undefined) {
      this.#madeUpError(message);
      return [];
    }
    if (message.parent_tool_use_id === null) {
      this.#answeredBy.add(message.message.model);
    }
    return this.#blocks.delivered(message, this.#conversation);
  }

  #madeUpError(message: AssistantMessage): void {
    this.#signInFailed ||=
      message.parent_tool_use_id === null && message.error === "authentication_failed";
    const words = message.message.content.flatMap((block) =>
      block.type === "text" ? [block.text] : [],
    );
    this.#madeUpErrorWords = words.length > 0 ? words.join("\n") : this.#madeUpErrorWords;
  }

  #takenWithoutCopy(message: ResultMessage): ReadonlyArray<HarnessReport> {
    const consumed =
      message.user_message_uuids ??
      (message.user_message_uuid === undefined ? [] : [message.user_message_uuid]);
    return consumed.flatMap((id) =>
      this.#untakenMessages.delete(id)
        ? [{ _tag: "MessageTaken" as const, id: SessionItemId.make(id), rawId: id }]
        : [],
    );
  }

  #result(message: ResultMessage): HarnessReport {
    const usage = usageOf(message, this.#resumed || this.#resultsGiven > 0, this.#answeredBy);
    this.#resultsGiven += 1;
    if (this.#stopped) {
      return { _tag: "TurnEnded", reason: "interrupted", message: null, stopReason: null, usage };
    }
    if (message.subtype === "success" && !message.is_error) {
      return { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage };
    }
    const named = message.subtype === "success" ? message.result : message.errors.join("\n");
    return {
      _tag: "TurnEnded",
      reason: "failed",
      message: named.trim().length > 0 ? named : (this.#madeUpErrorWords ?? message.subtype),
      stopReason: this.#stopReasonOf(message),
      usage,
    };
  }

  #stopReasonOf(message: ResultMessage): StopReason | null {
    if (
      message.subtype !== "success" &&
      message.startup_failure_reason === "resume_target_not_found"
    ) {
      return new ConversationGone({});
    }
    if (this.#signInFailed) {
      return new NotSignedIn({});
    }
    return this.#rejectedLimitResetsAt === null
      ? null
      : new UsageLimit({ resetsAt: this.#rejectedLimitResetsAt });
  }
}

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, SubagentOfItem } from "@dm-bench/core/host";
import { AnswerText, Thinking, ToolCall } from "@dm-bench/core/shapes";

import { askedOf } from "./asked-requests.ts";
import { blockItemId, itemReported, toolItemId } from "./items.ts";
import type { OpenToolCall, ToolCalls } from "./tool-calls.ts";

export type AssistantMessage = Extract<SDKMessage, { type: "assistant" }>;
type AssistantBlock = AssistantMessage["message"]["content"][number];
type StreamEvent = Extract<SDKMessage, { type: "stream_event" }>["event"];

const blockKey = (message: string, block: number): string => `${message}/${block}`;

/**
 * The blocks of Claude Code's answers in one Turn, as Session Items: each text or thinking
 * block of the main agent while it streams, and every block, of the main agent and of its
 * subagents, once its message is delivered.
 */
export class AssistantBlocks {
  readonly #toolCalls: ToolCalls;
  #streamingMessage = "";
  // Claude Code delivers one complete message for each block, in the order of the blocks (#38).
  readonly #blocksDeliveredByMessage = new Map<string, number>();
  readonly #streamingBlocks = new Map<string, AnswerText | Thinking>();

  constructor(toolCalls: ToolCalls) {
    this.#toolCalls = toolCalls;
  }

  /** The reports of a streamed event of the main agent, in the conversation `conversation`. */
  streamed(event: StreamEvent, conversation: string): ReadonlyArray<HarnessReport> {
    switch (event.type) {
      case "message_start":
        this.#streamingMessage = event.message.id;
        return [];
      case "content_block_start": {
        const block = event.content_block;
        if (block.type === "text") {
          return this.#blockChanged(
            conversation,
            event.index,
            new AnswerText({ text: block.text }),
          );
        }
        return block.type === "thinking"
          ? this.#blockChanged(conversation, event.index, new Thinking({ text: block.thinking }))
          : [];
      }
      case "content_block_delta": {
        const open = this.#streamingBlocks.get(blockKey(this.#streamingMessage, event.index));
        const { delta } = event;
        if (delta.type === "text_delta" && open?._tag === "AnswerText") {
          return this.#blockChanged(
            conversation,
            event.index,
            new AnswerText({ text: `${open.text}${delta.text}` }),
          );
        }
        return delta.type === "thinking_delta" && open?._tag === "Thinking"
          ? this.#blockChanged(
              conversation,
              event.index,
              new Thinking({ text: `${open.text}${delta.thinking}` }),
            )
          : [];
      }
      default:
        return [];
    }
  }

  #blockChanged(
    conversation: string,
    block: number,
    content: AnswerText | Thinking,
  ): ReadonlyArray<HarnessReport> {
    const id = blockItemId(conversation, this.#streamingMessage, block);
    this.#streamingBlocks.set(blockKey(this.#streamingMessage, block), content);
    return [itemReported(id, null, null, content, null)];
  }

  /** The reports of the blocks of a message Claude Code delivered, in `conversation`. */
  delivered(message: AssistantMessage, conversation: string): ReadonlyArray<HarnessReport> {
    const messageId = message.message.id;
    const first = this.#blocksDeliveredByMessage.get(messageId) ?? 0;
    this.#blocksDeliveredByMessage.set(messageId, first + message.message.content.length);
    const subagent = this.#toolCalls.subagentOf(message.parent_tool_use_id, conversation);
    return message.message.content.flatMap((block, offset) =>
      this.#block(conversation, message, first + offset, block, subagent),
    );
  }

  #block(
    conversation: string,
    message: AssistantMessage,
    place: number,
    block: AssistantBlock,
    subagent: SubagentOfItem | null,
  ): ReadonlyArray<HarnessReport> {
    const messageId = message.message.id;
    const id = blockItemId(conversation, messageId, place);
    switch (block.type) {
      case "text":
      case "thinking":
      case "redacted_thinking": {
        this.#streamingBlocks.delete(blockKey(messageId, place));
        const content =
          block.type === "text"
            ? new AnswerText({ text: block.text })
            : new Thinking({ text: block.type === "thinking" ? block.thinking : "" });
        const cutShortByStop = message.aborted === true;
        const closing = cutShortByStop ? "interrupted" : "completed";
        return [itemReported(id, message.uuid, subagent, content, closing)];
      }
      case "tool_use": {
        const open: OpenToolCall = {
          id: toolItemId(conversation, block.id),
          call: new ToolCall({
            tool: block.name,
            asked: askedOf(block.input),
            result: null,
            refused: false,
          }),
          subagent,
        };
        this.#toolCalls.opened(block.id, open);
        return [itemReported(open.id, block.id, subagent, open.call, null)];
      }
      default:
        return [];
    }
  }
}

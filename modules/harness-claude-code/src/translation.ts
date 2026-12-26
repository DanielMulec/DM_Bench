/**
 * The translation of what Claude Code delivers through the Agent SDK into the reports of the
 * Harness Contract, for one Turn. It passes over every message it has no kind of Session Item
 * for.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { AnswerText, SessionItemId } from "@dm-bench/core/shapes";
import { createHash } from "node:crypto";

/**
 * The id of the Session Item for a block of one of Claude Code's messages: computed from the
 * Harness Conversation, the message and the block's place in it, so that the same report
 * always lands on the same Session Item (ADR 0023).
 */
const blockItemId = (conversation: string, message: string, block: number): SessionItemId =>
  SessionItemId.make(
    createHash("sha256")
      .update(["text", conversation, message, String(block)].join("\u0000"))
      .digest("hex")
      .slice(0, 32),
  );

interface OpenText {
  readonly id: SessionItemId;
  readonly text: string;
}

/** Reads Claude Code's messages of one Turn, whose user message has the id `messageId`. */
export class Translation {
  readonly #messageId: string;
  #conversation = "";
  #streamingMessage = "";
  // Claude Code delivers one complete message for each block, in the order of the blocks.
  readonly #blocksDelivered = new Map<string, number>();
  readonly #openTexts = new Map<string, OpenText>();

  constructor(messageId: string) {
    this.#messageId = messageId;
  }

  read(message: SDKMessage): ReadonlyArray<HarnessReport> {
    switch (message.type) {
      case "system":
        return this.#system(message);
      case "user":
        return this.#user(message);
      case "stream_event":
        return message.parent_tool_use_id === null ? this.#streamEvent(message.event) : [];
      case "assistant":
        return message.parent_tool_use_id === null ? this.#assistant(message) : [];
      case "result":
        return [this.#result(message)];
      default:
        return [];
    }
  }

  #system(message: Extract<SDKMessage, { type: "system" }>): ReadonlyArray<HarnessReport> {
    if (message.subtype !== "init") {
      return [];
    }
    this.#conversation = message.session_id;
    return [{ _tag: "ConversationNamed", conversationId: message.session_id }];
  }

  // Claude Code's copy of the user's message comes back under the id it was handed in under.
  #user(message: Extract<SDKMessage, { type: "user" }>): ReadonlyArray<HarnessReport> {
    return "isReplay" in message && message.isReplay && message.uuid === this.#messageId
      ? [{ _tag: "MessageTaken", id: SessionItemId.make(this.#messageId), rawId: message.uuid }]
      : [];
  }

  #streamEvent(
    event: Extract<SDKMessage, { type: "stream_event" }>["event"],
  ): ReadonlyArray<HarnessReport> {
    switch (event.type) {
      case "message_start":
        this.#streamingMessage = event.message.id;
        return [];
      case "content_block_start":
        return event.content_block.type === "text"
          ? this.#textChanged(event.index, event.content_block.text)
          : [];
      case "content_block_delta": {
        const open = this.#openTexts.get(this.#key(this.#streamingMessage, event.index));
        return event.delta.type === "text_delta" && open !== undefined
          ? this.#textChanged(event.index, `${open.text}${event.delta.text}`)
          : [];
      }
      default:
        return [];
    }
  }

  #textChanged(block: number, text: string): ReadonlyArray<HarnessReport> {
    const id = blockItemId(this.#conversation, this.#streamingMessage, block);
    this.#openTexts.set(this.#key(this.#streamingMessage, block), { id, text });
    return [
      { _tag: "ItemReported", id, rawId: null, content: new AnswerText({ text }), closing: null },
    ];
  }

  #assistant(message: Extract<SDKMessage, { type: "assistant" }>): ReadonlyArray<HarnessReport> {
    const messageId = message.message.id;
    const first = this.#blocksDelivered.get(messageId) ?? 0;
    this.#blocksDelivered.set(messageId, first + message.message.content.length);
    return message.message.content.flatMap((block, offset): ReadonlyArray<HarnessReport> => {
      if (block.type !== "text") {
        return [];
      }
      this.#openTexts.delete(this.#key(messageId, first + offset));
      return [
        {
          _tag: "ItemReported",
          id: blockItemId(this.#conversation, messageId, first + offset),
          rawId: message.uuid,
          content: new AnswerText({ text: block.text }),
          closing: "completed",
        },
      ];
    });
  }

  #result(message: Extract<SDKMessage, { type: "result" }>): HarnessReport {
    if (message.subtype === "success") {
      return message.is_error
        ? { _tag: "TurnEnded", reason: "failed", message: message.result }
        : { _tag: "TurnEnded", reason: "completed", message: null };
    }
    return {
      _tag: "TurnEnded",
      reason: "failed",
      message: message.errors.length > 0 ? message.errors.join("\n") : message.subtype,
    };
  }

  #key(message: string, block: number): string {
    return `${message}/${block}`;
  }
}

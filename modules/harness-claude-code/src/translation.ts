/**
 * The translation of what Claude Code delivers through the Agent SDK into the reports of the
 * Harness Contract, for one Turn. It passes over every message it has no kind of Session Item
 * for.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { AnswerText, SessionItemId, TurnUsage } from "@dm-bench/core/shapes";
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

type ResultMessage = Extract<SDKMessage, { type: "result" }>;

interface ModelTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
}

const isModelTokens = (value: unknown): value is ModelTokens =>
  typeof value === "object" &&
  value !== null &&
  "inputTokens" in value &&
  typeof value.inputTokens === "number" &&
  "outputTokens" in value &&
  typeof value.outputTokens === "number" &&
  "cacheReadInputTokens" in value &&
  typeof value.cacheReadInputTokens === "number" &&
  "cacheCreationInputTokens" in value &&
  typeof value.cacheCreationInputTokens === "number";

/**
 * What each Model used in this Turn, or null when Claude Code did not say. `modelUsage`
 * carries what a resumed conversation used before, so on a resumed Turn only the figures
 * since the last result tell this Turn's own.
 */
const modelsOf = (
  message: ResultMessage,
  resumed: boolean,
): ReadonlyArray<readonly [string, ModelTokens]> | null => {
  const sinceLast: unknown =
    "model_usage_since_last_result" in message ? message.model_usage_since_last_result : null;
  const perModel: object | null =
    typeof sinceLast === "object" && sinceLast !== null
      ? sinceLast
      : resumed
        ? null
        : message.modelUsage;
  return perModel === null
    ? null
    : Object.entries(perModel).flatMap(([model, tokens]: [string, unknown]) =>
        isModelTokens(tokens) ? [[model, tokens] as const] : [],
      );
};

const sumOf = (tokens: ModelTokens): number =>
  tokens.inputTokens +
  tokens.outputTokens +
  tokens.cacheReadInputTokens +
  tokens.cacheCreationInputTokens;

/**
 * The usage totals of a Turn (ADR 0026): the main agent's tokens as Claude Code counts them
 * for its main loop, the Models that worked, and the tokens of everything else they did.
 * When Claude Code gives no figures of this Turn alone, the Models are those that answered
 * in it, and the other work is unknown.
 */
const usageOf = (
  message: ResultMessage,
  resumed: boolean,
  answeredBy: ReadonlySet<string>,
): TurnUsage => {
  const main: ModelTokens = {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadInputTokens: message.usage.cache_read_input_tokens,
    cacheCreationInputTokens: message.usage.cache_creation_input_tokens,
  };
  const models = modelsOf(message, resumed);
  const all = models?.reduce((total, [, tokens]) => total + sumOf(tokens), 0) ?? null;
  return new TurnUsage({
    inputTokens: main.inputTokens,
    outputTokens: main.outputTokens,
    cacheReadTokens: main.cacheReadInputTokens,
    cacheWriteTokens: main.cacheCreationInputTokens,
    models: models?.map(([model]) => model) ?? [...answeredBy],
    otherTokens: all === null ? null : Math.max(0, all - sumOf(main)),
  });
};

/** Reads Claude Code's messages of one Turn, whose user message has the id `messageId`. */
export class Translation {
  readonly #messageId: string;
  #conversation = "";
  #streamingMessage = "";
  // Claude Code delivers one complete message for each block, in the order of the blocks.
  readonly #blocksDelivered = new Map<string, number>();
  // The text so far of each text block that is still streaming.
  readonly #openTexts = new Map<string, string>();

  readonly #resumed: boolean;
  // The Models that answered in the main conversation.
  readonly #answeredBy = new Set<string>();
  // The words of the last error message Claude Code made up, for a result that names none.
  #errorWords: string | null = null;

  /** `resumed` tells whether the Turn resumed a Harness Conversation. */
  constructor(messageId: string, resumed: boolean) {
    this.#messageId = messageId;
    this.#resumed = resumed;
  }

  read(message: SDKMessage): ReadonlyArray<HarnessReport> {
    switch (message.type) {
      case "system":
        return this.#system(message);
      case "user":
        return [...this.#position(message), ...this.#user(message)];
      case "stream_event":
        return message.parent_tool_use_id === null ? this.#streamEvent(message.event) : [];
      case "assistant":
        return message.parent_tool_use_id === null
          ? [...this.#position(message), ...this.#assistant(message)]
          : [];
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

  /**
   * A message of the main conversation that Claude Code keeps moves the position a later
   * Turn resumes at. A message Claude Code made up for an error is no such message.
   */
  #position(
    message: Extract<SDKMessage, { type: "user" | "assistant" }>,
  ): ReadonlyArray<HarnessReport> {
    const kept =
      message.parent_tool_use_id === null &&
      message.uuid !== undefined &&
      !("error" in message && message.error !== undefined);
    return kept && message.uuid !== undefined
      ? [{ _tag: "ResumePositionMoved", position: message.uuid }]
      : [];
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
          ? this.#textChanged(event.index, `${open}${event.delta.text}`)
          : [];
      }
      default:
        return [];
    }
  }

  #textChanged(block: number, text: string): ReadonlyArray<HarnessReport> {
    const id = blockItemId(this.#conversation, this.#streamingMessage, block);
    this.#openTexts.set(this.#key(this.#streamingMessage, block), text);
    return [
      { _tag: "ItemReported", id, rawId: null, content: new AnswerText({ text }), closing: null },
    ];
  }

  #assistant(message: Extract<SDKMessage, { type: "assistant" }>): ReadonlyArray<HarnessReport> {
    // A message Claude Code makes up for an error, such as a missing sign-in, is no answer:
    // its words end the Turn, with the result.
    if (message.error !== undefined) {
      const words = message.message.content.flatMap((block) =>
        block.type === "text" ? [block.text] : [],
      );
      this.#errorWords = words.length > 0 ? words.join("\n") : this.#errorWords;
      return [];
    }
    this.#answeredBy.add(message.message.model);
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

  #result(message: ResultMessage): HarnessReport {
    const usage = usageOf(message, this.#resumed, this.#answeredBy);
    if (message.subtype === "success" && !message.is_error) {
      return { _tag: "TurnEnded", reason: "completed", message: null, usage };
    }
    const named = message.subtype === "success" ? message.result : message.errors.join("\n");
    return {
      _tag: "TurnEnded",
      reason: "failed",
      message: named.trim().length > 0 ? named : (this.#errorWords ?? message.subtype),
      usage,
    };
  }

  #key(message: string, block: number): string {
    return `${message}/${block}`;
  }
}

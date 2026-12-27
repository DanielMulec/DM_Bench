/**
 * The translation of what Claude Code delivers through the Agent SDK into the reports of the
 * Harness Contract, for one Turn: the answer's text, thinking and tool calls, of the main
 * agent and of its subagents, Claude Code's asks whether a tool may run, the user's messages
 * Claude Code took, when the Turn ends, and what stopped a Turn that failed. It passes over
 * every message it has no kind of Session Item for.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, ItemReported, SubagentOfItem } from "@dm-bench/core/host";
import {
  AnswerText,
  AskedQuestion,
  ConversationGone,
  HarnessRequest,
  NotSignedIn,
  Permission,
  PermissionAnswer,
  PlanAnswer,
  PlanApproval,
  Question,
  QuestionAnswers,
  QuestionOption,
  SessionItemId,
  Thinking,
  ToolCall,
  TurnUsage,
  UsageLimit,
} from "@dm-bench/core/shapes";
import type { RequestAnswer, StopReason } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";
import { createHash } from "node:crypto";

import { fileChangeOf } from "./file-change.ts";
import { permissionDetailOf } from "./permission-detail.ts";
import { ResumePosition } from "./resume-position.ts";

type AssistantMessage = Extract<SDKMessage, { type: "assistant" }>;
type AssistantBlock = AssistantMessage["message"]["content"][number];
type UserMessage = Extract<SDKMessage, { type: "user" }>;
type StreamEvent = Extract<SDKMessage, { type: "stream_event" }>["event"];
type RateLimitEvent = Extract<SDKMessage, { type: "rate_limit_event" }>;

// A report of the account's limits that rejects the account, with when the limit resets.
const decodeRejectedLimit = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Literal("rejected"), resetsAt: Schema.Finite }),
);

/**
 * The id of a Session Item: computed from the Harness Conversation and what Claude Code names
 * for it, so that the same report always lands on the same Session Item (ADR 0023).
 */
const itemId = (...parts: ReadonlyArray<string>): SessionItemId =>
  SessionItemId.make(createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32));

// A text or thinking block's Session Item: by the message and the block's place in it. The
// first part is "text" for every block, as it was before thinking had Session Items, so that
// the ids already saved stay the ones computed now (ADR 0023).
const blockItemId = (conversation: string, message: string, block: number): SessionItemId =>
  itemId("text", conversation, message, String(block));

// A tool call's Session Item: by the tool call's own id.
const toolItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("tool", conversation, toolUseId);

// A Harness Request's Session Item: by the tool call it is about.
const requestItemId = (conversation: string, toolUseId: string): SessionItemId =>
  itemId("request", conversation, toolUseId);

/** What Claude Code tells when it asks whether a tool may run, as far as a request shows it. */
export interface ToolAsk {
  readonly tool: string;
  /** The input of the tool call, as Claude Code gives it. */
  readonly input: unknown;
  readonly toolUseID: string;
  /** Claude Code's own id of the ask. */
  readonly requestId?: string | undefined;
  /** Claude Code's own sentence for what it asks. */
  readonly title?: string | undefined;
  /** Claude Code's own reason for asking. */
  readonly decisionReason?: string | undefined;
  /** The path that made Claude Code ask. */
  readonly blockedPath?: string | undefined;
}

// Whether no two of the texts are the same.
const distinct = (texts: ReadonlyArray<string>): boolean => new Set(texts).size === texts.length;

// The input of Claude Code's tool for asking the user questions, as far as a request shows it:
// questions of their own texts, each with options of their own labels, since the answers go
// back under each question's text and an answer names its options by their labels.
const decodeQuestions = Schema.decodeUnknownOption(
  Schema.Struct({
    questions: Schema.NonEmptyArray(
      Schema.Struct({
        question: Schema.String,
        header: Schema.String,
        options: Schema.NonEmptyArray(
          Schema.Struct({ label: Schema.String, description: Schema.String }),
        ).check(
          Schema.makeFilter(
            (options) =>
              distinct(options.map((option) => option.label)) || "two options share a label",
          ),
        ),
        multiSelect: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(
      Schema.makeFilter(
        (questions) =>
          distinct(questions.map((asked) => asked.question)) || "two questions share a text",
      ),
    ),
  }),
);

// The input of Claude Code's tool for presenting a plan for approval: the plan in Markdown.
const decodePlan = Schema.decodeUnknownOption(Schema.Struct({ plan: Schema.String }));

/** What a Harness Request asks, by variant, before the user answered. */
export type AskedRequest = Permission | Question | PlanApproval;

/**
 * The question or plan approval that Claude Code's ask about a tool is, when it is one: its
 * tool for presenting a plan, which shows no plan when its input holds none, and its tool for
 * asking the user, with an input of the form it has. Every other ask, and a question that
 * cannot be shown and answered, is a permission, which the user allows or denies.
 */
const userRequestOf = (ask: ToolAsk, toolCall: SessionItemId): Question | PlanApproval | null => {
  switch (ask.tool) {
    case "AskUserQuestion":
      return Option.match(decodeQuestions(ask.input), {
        onNone: () => null,
        onSome: ({ questions }) =>
          new Question({
            questions: questions.map(
              (asked) =>
                new AskedQuestion({
                  text: asked.question,
                  header: asked.header,
                  options: asked.options.map((option) => new QuestionOption(option)),
                  multiSelect: asked.multiSelect ?? false,
                }),
            ),
            toolCall,
            answer: null,
          }),
      });
    case "ExitPlanMode":
      return new PlanApproval({
        plan: Option.match(decodePlan(ask.input), { onNone: () => "", onSome: ({ plan }) => plan }),
        toolCall,
        answer: null,
      });
    default:
      return null;
  }
};

// The request with the user's answer recorded in it, or with none when Claude Code no longer
// waited for one; an answer the request does not offer is none.
const answeredRequest = (request: AskedRequest, answer: RequestAnswer | null): AskedRequest => {
  switch (request._tag) {
    case "Permission": {
      const { asked, blockedPath, change, detail, reason, sentence, tool, toolCall } = request;
      return new Permission({
        tool,
        asked,
        detail,
        change,
        toolCall,
        sentence,
        reason,
        blockedPath,
        answer: Schema.is(PermissionAnswer)(answer) ? answer : null,
      });
    }
    case "Question":
      return new Question({
        questions: request.questions,
        toolCall: request.toolCall,
        answer: Schema.is(QuestionAnswers)(answer) ? answer : null,
      });
    case "PlanApproval":
      return new PlanApproval({
        plan: request.plan,
        toolCall: request.toolCall,
        answer: Schema.is(PlanAnswer)(answer) ? answer : null,
      });
  }
};

// The fields of a tool's input that say best what it was asked, in this order.
const summaryFields = [
  "command",
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "url",
  "query",
  "description",
];

// The first text in a value, looking into its fields and entries in their order.
const firstText = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return value;
  }
  const inner =
    typeof value === "object" && value !== null
      ? Array.isArray(value)
        ? (value as ReadonlyArray<unknown>)
        : Object.values(value)
      : [];
  for (const entry of inner) {
    const found = firstText(entry);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

/**
 * What a tool was asked, in a few words: the field of its input that tells most; nothing for an
 * input with no entries, as EnterPlanMode's.
 */
const askedOf = (input: unknown): string => {
  if (typeof input !== "object" || input === null || Object.keys(input).length === 0) {
    return "";
  }
  const fields = new Map<string, unknown>(Object.entries(input));
  const summary = summaryFields
    .map((name) => fields.get(name))
    .find((value) => typeof value === "string");
  return typeof summary === "string" ? summary : (firstText(input) ?? JSON.stringify(input));
};

// The text of one block of a tool's result: a text, or a tool that was loaded by its name.
const blockText = (block: unknown): ReadonlyArray<string> => {
  if (typeof block !== "object" || block === null) {
    return [];
  }
  if ("text" in block && typeof block.text === "string") {
    return [block.text];
  }
  return "tool_name" in block && typeof block.tool_name === "string" ? [block.tool_name] : [];
};

// The text of a tool's result, as Claude Code hands it back: a text or a list of blocks.
const resultText = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content)
    ? (content as ReadonlyArray<unknown>).flatMap(blockText).join("\n")
    : "";
};

interface ToolResult {
  readonly toolUseId: string;
  readonly content: unknown;
  readonly failed: boolean;
}

const toolResultsOf = (message: UserMessage): ReadonlyArray<ToolResult> => {
  const { content } = message.message;
  return typeof content === "string"
    ? []
    : content.flatMap((block) =>
        block.type === "tool_result"
          ? [
              {
                toolUseId: block.tool_use_id,
                content: block.content,
                failed: block.is_error === true,
              },
            ]
          : [],
      );
};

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

interface OpenToolCall {
  readonly id: SessionItemId;
  readonly call: ToolCall;
  readonly subagent: SubagentOfItem | null;
}

interface OpenRequest {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly request: AskedRequest;
  readonly subagent: SubagentOfItem | null;
}

// Claude Code's own words, or null when it gave none.
const presentOrNull = (text: unknown): string | null =>
  typeof text === "string" && text.trim().length > 0 ? text : null;

/** Reads Claude Code's messages of one Turn, whose user message has the id `messageId`. */
export class Translation {
  readonly #messageId: string;
  #conversation = "";
  #streamingMessage = "";
  // Claude Code delivers one complete message for each block, in the order of the blocks.
  readonly #blocksDelivered = new Map<string, number>();
  // The content so far of each text or thinking block that is still streaming.
  readonly #openBlocks = new Map<string, AnswerText | Thinking>();
  // Each tool call by Claude Code's own id, as reported last.
  readonly #toolCalls = new Map<string, OpenToolCall>();
  // The tool calls the user refused, by Claude Code's own id.
  readonly #refused = new Set<string>();
  // The Harness Requests still open, by Claude Code's own id of their tool call.
  readonly #requests = new Map<string, OpenRequest>();
  // Who waits for a tool call to be read, by Claude Code's own id of the tool call.
  readonly #toolCallReaders = new Map<string, Array<() => void>>();
  // The tool calls whose request Claude Code gave up before the user answered, as on a stop.
  readonly #withdrawn = new Set<string>();
  // Whether the Turn runs on a conversation it resumed, whose figures carry earlier Turns.
  #resumed: boolean;
  // The Models that answered in the main conversation.
  readonly #answeredBy = new Set<string>();
  // The words of the last error message Claude Code made up, for a result that names none.
  #errorWords: string | null = null;
  // Whether Claude Code made up an error message of the main agent for a failed sign-in.
  #signInFailed = false;
  // When the usage limit that Claude Code last reported as rejecting the account in this Turn
  // resets; null while it reported none. Only such a report is kept in a recording, so a later
  // report of the account's limits does not undo it, live or played back.
  #limitResetsAt: DateTime.Utc | null = null;
  // Whether the user stopped the Turn, whose result then ends it as interrupted.
  #stopped = false;
  // The user's messages handed in while the Turn runs that Claude Code has not taken yet, by
  // their id.
  readonly #untaken = new Set<string>();
  // How many results Claude Code gave in this Turn: it goes on after a result to take a
  // message handed in that it had not taken.
  #results = 0;
  // Where a later Turn resumes the conversation, once a result settles it.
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
    this.#untaken.add(id);
  }

  // Notes that the user refused the tool call with Claude Code's id `toolUseId`.
  #refuse(toolUseId: string): void {
    this.#refused.add(toolUseId);
  }

  /**
   * Settles once Claude Code's message with the tool call `toolUseId` has been read: Claude
   * Code may ask about a tool call before its message is read.
   */
  toolCallRead(toolUseId: string): Promise<void> {
    if (this.#toolCalls.has(toolUseId)) {
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#toolCallReaders.set(toolUseId, [
      ...(this.#toolCallReaders.get(toolUseId) ?? []),
      resolve,
    ]);
    return promise;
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
    this.#requests.set(ask.toolUseID, open);
    return { item: this.#requestItem(open, null), request };
  }

  /**
   * Closes the Harness Request about the tool call `toolUseId`: completed with the user's
   * answer, or interrupted when Claude Code no longer waited for one. A Deny and Keep planning
   * refuse the call; a call whose request was given up did not finish.
   */
  requestClosed(toolUseId: string, answer: RequestAnswer | null): ItemReported | undefined {
    const open = this.#requests.get(toolUseId);
    if (open === undefined) {
      return undefined;
    }
    this.#requests.delete(toolUseId);
    if (answer?._tag === "Deny" || answer?._tag === "KeepPlanning") {
      this.#refuse(toolUseId);
    }
    if (answer === null) {
      this.#withdrawn.add(toolUseId);
    }
    return this.#requestItem(
      { ...open, request: answeredRequest(open.request, answer) },
      answer === null ? "interrupted" : "completed",
    );
  }

  #requestItem(open: OpenRequest, closing: ItemReported["closing"]): ItemReported {
    return this.#item(
      open.id,
      open.rawId,
      open.subagent,
      new HarnessRequest({ request: open.request }),
      closing,
    );
  }

  read(message: SDKMessage): ReadonlyArray<HarnessReport> {
    switch (message.type) {
      case "system":
        return this.#system(message);
      case "user":
        this.#position.seen(message);
        return this.#user(message);
      case "stream_event":
        return message.parent_tool_use_id === null ? this.#streamEvent(message.event) : [];
      case "assistant":
        this.#position.seen(message);
        return this.#assistant(message);
      case "result":
        return [
          ...this.#takenBy(message),
          ...this.#position.settled(message.subtype === "success" && !message.is_error),
          this.#result(message),
        ];
      case "rate_limit_event":
        return this.#rateLimit(message);
      default:
        return [];
    }
  }

  // A usage limit that rejects the account, with when it resets, in seconds since 1970; a
  // report without a time it can tell is passed over.
  #rateLimit(message: RateLimitEvent): ReadonlyArray<HarnessReport> {
    const info: unknown = message.rate_limit_info;
    const rejected = Option.flatMap(decodeRejectedLimit(info), ({ resetsAt }) =>
      DateTime.make(resetsAt * 1000),
    );
    this.#limitResetsAt = Option.getOrElse(rejected, () => this.#limitResetsAt);
    return [];
  }

  // The conversation Claude Code names at its start, which is reported with the place a
  // result settles in it.
  #system(message: Extract<SDKMessage, { type: "system" }>): ReadonlyArray<HarnessReport> {
    if (message.subtype === "init") {
      this.#conversation = message.session_id;
      this.#position.named(message.session_id);
    }
    return [];
  }

  // Claude Code's copy of a message of the user's comes back under the id it was handed in
  // under, the Turn's first and each one handed in while it runs; a tool's result comes back
  // as a user message too.
  #user(message: UserMessage): ReadonlyArray<HarnessReport> {
    if ("isReplay" in message && message.isReplay) {
      const id = message.uuid;
      if (id === undefined || (id !== this.#messageId && !this.#untaken.delete(id))) {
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
    const refused = this.#refused.has(result.toolUseId);
    const call = new ToolCall({
      tool: open.call.tool,
      asked: open.call.asked,
      result: resultText(result.content),
      refused,
    });
    this.#toolCalls.set(result.toolUseId, { ...open, call });
    // Claude Code answers a tool call that a stop cut short with an error result: it did not
    // finish, and did not fail.
    const closing =
      this.#withdrawn.has(result.toolUseId) || (result.failed && this.#stopped)
        ? "interrupted"
        : result.failed
          ? "failed"
          : "completed";
    return [this.#item(open.id, result.toolUseId, open.subagent, call, closing)];
  }

  #streamEvent(event: StreamEvent): ReadonlyArray<HarnessReport> {
    switch (event.type) {
      case "message_start":
        this.#streamingMessage = event.message.id;
        return [];
      case "content_block_start": {
        const block = event.content_block;
        if (block.type === "text") {
          return this.#blockChanged(event.index, new AnswerText({ text: block.text }));
        }
        return block.type === "thinking"
          ? this.#blockChanged(event.index, new Thinking({ text: block.thinking }))
          : [];
      }
      case "content_block_delta": {
        const open = this.#openBlocks.get(this.#key(this.#streamingMessage, event.index));
        const { delta } = event;
        if (delta.type === "text_delta" && open?._tag === "AnswerText") {
          return this.#blockChanged(
            event.index,
            new AnswerText({ text: `${open.text}${delta.text}` }),
          );
        }
        return delta.type === "thinking_delta" && open?._tag === "Thinking"
          ? this.#blockChanged(event.index, new Thinking({ text: `${open.text}${delta.thinking}` }))
          : [];
      }
      default:
        return [];
    }
  }

  #blockChanged(block: number, content: AnswerText | Thinking): ReadonlyArray<HarnessReport> {
    const id = blockItemId(this.#conversation, this.#streamingMessage, block);
    this.#openBlocks.set(this.#key(this.#streamingMessage, block), content);
    return [this.#item(id, null, null, content, null)];
  }

  #assistant(message: AssistantMessage): ReadonlyArray<HarnessReport> {
    // A message Claude Code makes up for an error, such as a missing sign-in, is no answer:
    // its words end the Turn, with the result.
    if (message.error !== undefined) {
      this.#signInFailed ||=
        message.parent_tool_use_id === null && message.error === "authentication_failed";
      const words = message.message.content.flatMap((block) =>
        block.type === "text" ? [block.text] : [],
      );
      this.#errorWords = words.length > 0 ? words.join("\n") : this.#errorWords;
      return [];
    }
    if (message.parent_tool_use_id === null) {
      this.#answeredBy.add(message.message.model);
    }
    const messageId = message.message.id;
    const first = this.#blocksDelivered.get(messageId) ?? 0;
    this.#blocksDelivered.set(messageId, first + message.message.content.length);
    const subagent = this.#subagentOf(message.parent_tool_use_id);
    return message.message.content.flatMap((block, offset) =>
      this.#block(message, first + offset, block, subagent),
    );
  }

  #block(
    message: AssistantMessage,
    place: number,
    block: AssistantBlock,
    subagent: SubagentOfItem | null,
  ): ReadonlyArray<HarnessReport> {
    const messageId = message.message.id;
    const id = blockItemId(this.#conversation, messageId, place);
    switch (block.type) {
      case "text":
      case "thinking":
      case "redacted_thinking": {
        this.#openBlocks.delete(this.#key(messageId, place));
        const content =
          block.type === "text"
            ? new AnswerText({ text: block.text })
            : new Thinking({ text: block.type === "thinking" ? block.thinking : "" });
        // Claude Code marks a message that a stop cut short, which may end mid-word.
        const closing = message.aborted === true ? "interrupted" : "completed";
        return [this.#item(id, message.uuid, subagent, content, closing)];
      }
      case "tool_use": {
        const open: OpenToolCall = {
          id: toolItemId(this.#conversation, block.id),
          call: new ToolCall({
            tool: block.name,
            asked: askedOf(block.input),
            result: null,
            refused: false,
          }),
          subagent,
        };
        this.#toolCalls.set(block.id, open);
        for (const read of this.#toolCallReaders.get(block.id) ?? []) {
          read();
        }
        this.#toolCallReaders.delete(block.id);
        return [this.#item(open.id, block.id, subagent, open.call, null)];
      }
      default:
        return [];
    }
  }

  // The subagent a message comes from, by the tool call that started it; null for the main
  // agent. Its parent is the subagent that made that tool call.
  #subagentOf(toolUseId: string | null): SubagentOfItem | null {
    if (toolUseId === null) {
      return null;
    }
    const started = this.#toolCalls.get(toolUseId);
    return {
      id: started?.id ?? toolItemId(this.#conversation, toolUseId),
      parent: started?.subagent?.id ?? null,
    };
  }

  #item(
    id: SessionItemId,
    rawId: string | null,
    subagent: SubagentOfItem | null,
    content: ItemReported["content"],
    closing: ItemReported["closing"],
  ): ItemReported {
    return { _tag: "ItemReported", id, rawId, subagent, content, closing };
  }

  /**
   * The messages handed in that a result names as consumed and that gave no copy back, as
   * Claude Code does for a message of blank text: Claude Code took them.
   */
  #takenBy(message: ResultMessage): ReadonlyArray<HarnessReport> {
    const consumed =
      message.user_message_uuids ??
      (message.user_message_uuid === undefined ? [] : [message.user_message_uuid]);
    return consumed.flatMap((id) =>
      this.#untaken.delete(id)
        ? [{ _tag: "MessageTaken" as const, id: SessionItemId.make(id), rawId: id }]
        : [],
    );
  }

  /**
   * The end of Claude Code's work at a result, with the usage of that result alone: after the
   * first result, Claude Code's figures per Model count from its start, so only those since
   * the last result tell this result's own. Claude Code goes on after a result to take a
   * message handed in that it had not taken, and gives another result.
   */
  #result(message: ResultMessage): HarnessReport {
    const usage = usageOf(message, this.#resumed || this.#results > 0, this.#answeredBy);
    this.#results += 1;
    // Claude Code reports a stopped Turn as an error during its work; the user stopped it.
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
      message: named.trim().length > 0 ? named : (this.#errorWords ?? message.subtype),
      stopReason: this.#stopReasonOf(message),
      usage,
    };
  }

  /**
   * What stopped a Turn that failed, as far as Claude Code tells: it refused to start because
   * the conversation to resume was not found, it marked its failure as a failed sign-in, or it
   * reported a usage limit that rejects the account.
   */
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
    return this.#limitResetsAt === null ? null : new UsageLimit({ resetsAt: this.#limitResetsAt });
  }

  #key(message: string, block: number): string {
    return `${message}/${block}`;
  }
}

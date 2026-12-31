import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, ItemReported } from "@dm-bench/core/host";
import { Compaction, SessionItemId, TodoList } from "@dm-bench/core/shapes";
import type { RequestAnswer, Todo } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";
import { randomUUID } from "node:crypto";

import { ResumePosition } from "./resume-position.ts";
import type { AskedRequest, ToolAsk } from "./translation/asked-requests.ts";
import { AssistantBlocks } from "./translation/assistant-blocks.ts";
import type { AssistantMessage } from "./translation/assistant-blocks.ts";
import { BackgroundTasks, isTaskMessage } from "./translation/background-tasks.ts";
import { compactionItemId, itemReported, todoListItemId } from "./translation/items.ts";
import { OpenRequests } from "./translation/open-requests.ts";
import { Renaming } from "./translation/renaming.ts";
import { TodoTracking } from "./translation/todo-list.ts";
import { ToolCalls } from "./translation/tool-calls.ts";
import { resultText, toolResultsOf } from "./translation/tool-results.ts";
import type { ToolResult, UserMessage } from "./translation/tool-results.ts";
import { tiesOf, turnEndOf } from "./translation/turn-end.ts";
import type { TurnEnd } from "./translation/turn-end.ts";
import { takenAs, UntakenMessages } from "./translation/untaken-messages.ts";
import { standInModel, usageOf } from "./translation/usage.ts";
import type { ResultMessage } from "./translation/usage.ts";

export type { AskedRequest, ToolAsk } from "./translation/asked-requests.ts";

type RateLimitEvent = Extract<SDKMessage, { type: "rate_limit_event" }>;
type CompactBoundary = Extract<SDKMessage, { type: "system"; subtype: "compact_boundary" }>;

const decodeRejectedLimit = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Literal("rejected"), resetsAt: Schema.Finite }),
);

const decodeTaskNotice = Schema.decodeUnknownOption(
  Schema.Struct({
    origin: Schema.Struct({
      kind: Schema.Literal("task-notification"),
      runId: Schema.optional(Schema.String),
    }),
  }),
);

const decodeCompaction = Schema.decodeUnknownOption(
  Schema.Struct({
    compact_metadata: Schema.Struct({
      trigger: Schema.Literals(["manual", "auto"]),
      pre_tokens: Schema.Int,
      post_tokens: Schema.optional(Schema.Int),
    }),
  }),
);

/**
 * A conversation whose title is to be read, and what settles once the user stops the Turn
 * meanwhile, which gives the read up.
 */
export interface TitleToRead {
  readonly conversation: string;
  readonly stopped: Promise<void>;
}

type RunningTurn = "user" | "harness";

const opensATurn = (message: SDKMessage): boolean =>
  (message.type === "system" && message.subtype === "init") ||
  ((message.type === "assistant" || message.type === "stream_event") &&
    message.parent_tool_use_id === null);

/**
 * Reads Claude Code's messages along one stream into reports of the Harness Contract: of the Turn
 * whose user message has the id `messageId`, of each Turn after it, and of the Turns Claude Code
 * starts by itself while none runs. It passes over a message with no kind of Session Item.
 */
export class Translation {
  readonly #messageId: string;
  readonly #toolCalls = new ToolCalls();
  readonly #todos: TodoTracking;
  readonly #blocks: AssistantBlocks;
  readonly tasks: BackgroundTasks;
  #turn: RunningTurn | null = "user";
  #openedBy: SessionItemId | null = null;
  #turnsBegun = 1;
  readonly #requests = new OpenRequests(this.#toolCalls);
  #resumed: boolean;
  readonly #answeredBy = new Set<string>();
  #madeUpErrorWords: string | null = null;
  #signInFailed = false;
  #rejectedLimitResetsAt: DateTime.Utc | null = null;
  #stopped = false;
  readonly #untaken: UntakenMessages;
  #resultsGiven = 0;
  #keptBack: TurnEnd | null = null;
  readonly #position = new ResumePosition();
  readonly #renaming = new Renaming();
  #titleToRead: TitleToRead | null = null;
  #stopAsked = Promise.withResolvers<void>();

  /**
   * `resumed` tells whether the Turn resumed a Harness Conversation; `now` is the Harness Adapter's
   * clock, in milliseconds since 1970.
   */
  constructor(
    messageId: string,
    resumed: boolean,
    todoList: ReadonlyArray<Todo>,
    now: () => number,
  ) {
    this.#messageId = messageId;
    this.#untaken = new UntakenMessages(messageId);
    this.#resumed = resumed;
    this.#todos = new TodoTracking(todoList);
    this.#blocks = new AssistantBlocks(this.#toolCalls, this.#todos);
    this.tasks = new BackgroundTasks(this.#toolCalls, now);
  }

  get #conversation(): string {
    return this.#position.conversation ?? "";
  }

  /**
   * Notes that the Turn goes on in a new conversation, as one that resumed none, with no todo
   * list: Claude Code keeps the list of the tools that change one todo with its conversation
   * (#63).
   */
  startsAfresh(): void {
    this.#resumed = false;
    this.#keptBack = null;
    this.#todos.startsAfresh();
  }

  /**
   * Notes that the user stopped the Turn: the result that follows ends it as interrupted. The
   * number of the Turn stopped, or null when none runs.
   */
  stopped(): number | null {
    this.#stopped = true;
    this.#stopAsked.resolve();
    this.#stopAsked = Promise.withResolvers<void>();
    return this.#turn === null ? null : this.#turnsBegun;
  }

  /**
   * The reports once Claude Code's query has ended: the stream is no longer held, and a Turn that
   * has not ended ends as interrupted where the user stopped it, or with its end kept back.
   */
  queryEnded(): ReadonlyArray<HarnessReport> {
    return [
      ...this.tasks.release(),
      ...(this.#stopped && this.#turn !== null
        ? this.givenUp(this.#turnsBegun)
        : this.takeKeptBackEnd()),
    ];
  }

  /**
   * Ends the Turn numbered `turn` as interrupted, or as failed in Claude Code's `words`, unless
   * that Turn has ended; the stream stays held for the tasks that still run.
   */
  givenUp(
    turn: number,
    failedIn?: { readonly words: string | null },
  ): ReadonlyArray<HarnessReport> {
    if (this.#turn === null || this.#turnsBegun !== turn) {
      return [];
    }
    this.#turnOver();
    const reason = failedIn === undefined ? "interrupted" : "failed";
    const message = failedIn?.words ?? null;
    return [{ _tag: "TurnEnded", reason, message, stopReason: null, usage: null }];
  }

  /**
   * Notes the message of a next Turn, handed in while no Turn ran, under its id: the Turn is
   * the user's, and the wait for a Turn of Claude Code's own is over.
   */
  turnHandedIn(id: string): ReadonlyArray<HarnessReport> {
    this.#untaken.turnOver();
    const held = this.#beginTurn("user");
    this.#untaken.startsATurn(id);
    return held;
  }

  /**
   * Notes the user's message that the Turn begun last starts with, which may be a rename
   * command, under its id.
   */
  messageHandedIn(message: { readonly id: string; readonly text: string }): void {
    this.#renaming.handedIn(message);
  }

  /** Notes a name the Harness Adapter hands Claude Code, whose announcement names no command. */
  namedByHost(name: string): void {
    this.#renaming.namedByHost(name);
  }

  /** Notes that Claude Code refused a name the Harness Adapter handed it. */
  refusedToHost(name: string): void {
    this.#renaming.refusedToHost(name);
  }

  /**
   * The conversation whose title is to be read, once, as when Claude Code ran the user's rename
   * command and announced no title for it; null when none is.
   */
  takeTitleToRead(): TitleToRead | null {
    const toRead = this.#titleToRead;
    this.#titleToRead = null;
    return toRead;
  }

  /** The number of the Turn begun last on the stream. */
  get turnNumber(): number {
    return this.#turnsBegun;
  }

  /** Whether the Turn numbered `turn` runs, and the user has not stopped it. */
  runs(turn: number): boolean {
    return this.#turn !== null && this.#turnsBegun === turn && !this.#stopped;
  }

  #turnOver(): void {
    this.#turn = null;
    this.#keptBack = null;
    this.#untaken.turnOver();
    this.tasks.turnEnded();
  }

  #beginTurn(turn: RunningTurn): ReadonlyArray<HarnessReport> {
    this.#turn = turn;
    this.#keptBack = null;
    this.#turnsBegun += 1;
    this.#stopped = false;
    this.#answeredBy.clear();
    this.#madeUpErrorWords = null;
    this.#signInFailed = false;
    this.#rejectedLimitResetsAt = null;
    return this.tasks.turnBegan(turn);
  }

  // Claude Code takes a message handed in just after a turn in the one it then begins by itself
  // (`message-at-finish.jsonl`, #48), so that message counts as this Turn's.
  #harnessTurnBegan(): ReadonlyArray<HarnessReport> {
    const task = this.tasks.opener();
    this.#openedBy = task;
    return [{ _tag: "TurnStarted", turn: randomUUID(), task }, ...this.#beginTurn("harness")];
  }

  // Claude Code's result of a Turn it started for a task's notice names that task's run
  // (`origin.runId`, `background-watch-and-commands.jsonl`; #77).
  #openerNamedBy(message: ResultMessage): ReadonlyArray<HarnessReport> {
    const runId = Option.getOrUndefined(decodeTaskNotice(message))?.origin.runId;
    const task = runId === undefined ? undefined : this.tasks.ofRun(runId);
    if (this.#turn !== "harness" || task === undefined || task === this.#openedBy) {
      return [];
    }
    this.#openedBy = task;
    return [{ _tag: "TurnOpenedBy", task }];
  }

  get isStopped(): boolean {
    return this.#stopped;
  }

  /** Whether no Turn runs on the stream. */
  get idle(): boolean {
    return this.#turn === null;
  }

  /** Notes the user's message handed in while the Turn runs, under its id. */
  handedIn(id: string): void {
    this.#untaken.sentIntoTheTurn(id);
  }

  /**
   * Settles once Claude Code's message with the tool call `toolUseId` has been read: Claude
   * Code may ask about a tool call before its message is read.
   */
  toolCallRead(toolUseId: string): Promise<void> {
    return this.#toolCalls.awaitRegistration(toolUseId);
  }

  /**
   * Opens the Harness Request for what Claude Code asked about a tool, from the agent that made
   * the tool call it names. What it was asked is read from the ask itself, since an Allow runs the
   * input of the ask.
   */
  requestOpened(ask: ToolAsk): { readonly item: ItemReported; readonly request: AskedRequest } {
    return this.#requests.opened(ask, this.#conversation);
  }

  /**
   * Closes the Harness Request about the tool call `toolUseId`: completed with the user's
   * answer, or interrupted when Claude Code no longer waited for one. A Deny and Keep planning
   * refuse the call; a call whose request was given up did not finish.
   */
  requestClosed(toolUseId: string, answer: RequestAnswer | null): ItemReported | undefined {
    return this.#requests.closed(toolUseId, answer);
  }

  /**
   * The reports of one message of Claude Code's. It hands back each user message it takes under its
   * id (#38), but names one of blank text (#35) or an unknown command in its result alone. A Turn can
   * get more than one result (`message-at-finish.jsonl`), a notice one (`background-command-*`).
   */
  read(message: SDKMessage, firstUnread = false): ReadonlyArray<HarnessReport> {
    const opened = this.#turn === null && opensATurn(message) ? this.#harnessTurnBegan() : [];
    return [...opened, ...this.#reportsOf(message, firstUnread)];
  }

  #reportsOf(message: SDKMessage, firstUnread: boolean): ReadonlyArray<HarnessReport> {
    this.#renaming.read(message);
    if (isTaskMessage(message)) {
      return this.tasks.read(message, this.#conversation);
    }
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
        return this.#resulted(message, firstUnread);
      case "rate_limit_event":
        return this.#rateLimit(message);
      default:
        return this.#dropped(message);
    }
  }

  #dropped(message: unknown): ReadonlyArray<HarnessReport> {
    const dropped = this.#untaken.dropped(message);
    if (dropped === undefined) {
      return [];
    }
    const id = SessionItemId.make(dropped.id);
    const neverRead = { _tag: "MessageNeverRead", id, streamEnds: false } as const;
    if (dropped.isFirst) {
      const words = this.#keptBack?.message ?? null;
      const end = this.givenUp(this.#turnsBegun, this.#stopped ? undefined : { words });
      return [neverRead, ...end];
    }
    if (this.#untaken.letsTheEndGo && !this.#stopped) {
      this.#turnOver();
    }
    return [neverRead];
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
      this.#position.named(message.session_id);
    }
    return message.subtype === "compact_boundary" ? this.#compacted(message) : [];
  }

  #compacted(message: CompactBoundary): ReadonlyArray<HarnessReport> {
    return Option.match(decodeCompaction(message), {
      onNone: () => [],
      onSome: ({ compact_metadata: { post_tokens: after, pre_tokens: before, trigger } }) => [
        itemReported(
          compactionItemId(this.#conversation, message.uuid),
          message.uuid,
          null,
          new Compaction({
            by: trigger === "manual" ? "user" : "harness",
            tokensBefore: before,
            tokensAfter: after ?? null,
          }),
          "completed",
        ),
      ],
    });
  }

  #renamed(message: ResultMessage): ReadonlyArray<HarnessReport> {
    const ended = this.#renaming.ended(message);
    if (ended._tag === "ReadTitle" && !this.#stopped) {
      this.#titleToRead = { conversation: this.#conversation, stopped: this.#stopAsked.promise };
    }
    return ended._tag === "Named" ? [ended.report] : [];
  }

  #user(message: UserMessage): ReadonlyArray<HarnessReport> {
    if ("isReplay" in message && message.isReplay) {
      const id = message.uuid;
      return id !== undefined && (this.#untaken.taken(id) || id === this.#messageId)
        ? [...this.#begins(id), takenAs(id)]
        : [];
    }
    return toolResultsOf(message).flatMap((result) => this.#toolResult(result));
  }

  // A conversation DM Bench does not know yet is told as it begins, so that one whose first Turn is cut
  // can be resumed, as T3 Code and Orca, which name it themselves, have it before they start it (#108).
  #begins(id: string): ReadonlyArray<HarnessReport> {
    return this.#resumed || id !== this.#messageId ? [] : this.#position.begins(id);
  }

  #toolResult(result: ToolResult): ReadonlyArray<HarnessReport> {
    const reported = this.#toolCalls.applyResult(result.toolUseId, {
      result: resultText(result.content),
      refused: this.#requests.refused(result.toolUseId),
    });
    if (this.#todos.carries(result.toolUseId)) {
      const todos = this.#todos.resulted(result.toolUseId, result.output, result.failed);
      return todos === undefined
        ? []
        : [
            itemReported(
              todoListItemId(this.#conversation, result.toolUseId),
              result.toolUseId,
              null,
              new TodoList({ todos }),
              "completed",
            ),
          ];
    }
    if (reported === undefined) {
      return [];
    }
    const cutShortByStop = result.failed && this.#stopped;
    const closing =
      this.#requests.givenUp(result.toolUseId) || cutShortByStop
        ? "interrupted"
        : result.failed
          ? "failed"
          : "completed";
    return [itemReported(reported.id, result.toolUseId, reported.subagent, reported.call, closing)];
  }

  #assistant(message: AssistantMessage): ReadonlyArray<HarnessReport> {
    if (message.error !== undefined) {
      this.#madeUpError(message);
      return [];
    }
    if (message.parent_tool_use_id === null && message.message.model !== standInModel) {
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

  // A failed result given before Claude Code read the message the user's Turn starts with can be an
  // earlier turn's, or say why the process ends: only what follows shows which (#101).
  #resulted(message: ResultMessage, firstUnread: boolean): ReadonlyArray<HarnessReport> {
    const usage = usageOf(message, this.#resumed || this.#resultsGiven > 0, this.#answeredBy);
    this.#resultsGiven += 1;
    const ties = tiesOf(message);
    const isOfAnotherTurn =
      this.#turn === null ||
      this.#untaken.areOfEndedTurns(ties) ||
      (this.#turn === "user" && Option.isSome(decodeTaskNotice(message)));
    const taken = ties.filter((id) => this.#untaken.taken(id)).map(takenAs);
    if (isOfAnotherTurn) {
      return taken;
    }
    const end = turnEndOf(
      message,
      {
        stopped: this.#stopped,
        madeUpErrorWords: this.#madeUpErrorWords,
        signInFailed: this.#signInFailed,
        rejectedLimitResetsAt: this.#rejectedLimitResetsAt,
      },
      usage,
    );
    const settled = this.#position.settled(message.subtype === "success" && !message.is_error);
    if (firstUnread && ties.length === 0 && end.reason === "failed" && end.stopReason === null) {
      this.#keptBack = end;
      return settled;
    }
    return [
      ...this.#openerNamedBy(message),
      ...taken,
      ...settled,
      ...this.#renamed(message),
      this.#ended(end),
    ];
  }

  #ended(ending: TurnEnd): TurnEnd {
    this.#keptBack = null;
    if (ending.reason !== "completed" || !this.#untaken.holdsTheEnd()) {
      this.#turnOver();
    }
    return ending;
  }

  /**
   * Ends the Turn with the failed end kept back, once no other can follow it: nothing where there is
   * none, or where Claude Code took the message the Turn starts with, or the user stopped the Turn,
   * since.
   */
  takeKeptBackEnd(): ReadonlyArray<TurnEnd> {
    const end = this.#keptBack;
    return end === null || this.#stopped || !this.#untaken.firstIsUntaken ? [] : [this.#ended(end)];
  }
}

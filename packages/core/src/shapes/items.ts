import { Effect, Schema, SchemaTransformation } from "effect";
import { QueuedMessageId, SessionItemId, TurnId } from "./ids.ts";
import { StoredImage } from "./images.ts";
import { HarnessRequest } from "./requests.ts";

/**
 * How a Session Item closed: as completed or failed, interrupted when its Turn ended before it
 * finished, or cancelled when DM Bench closed it: at its next start, or a message of the user's
 * as its Turn ended, where the Harness may have it and never said so.
 */
export const ItemClosing = Schema.Literals(["completed", "failed", "interrupted", "cancelled"]);
export type ItemClosing = typeof ItemClosing.Type;

export class UserMessage extends Schema.TaggedClass<
  UserMessage,
  { readonly brand: unique symbol }
>()("UserMessage", {
  /** Empty for a message of images alone. */
  text: Schema.String,
  /** The access that sent it. */
  sentBy: Schema.String,
  /** In the order they were attached. */
  images: Schema.Array(StoredImage).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
  /** The id it was sent under where it waited as a Queued Message, else null. */
  queuedAs: Schema.NullOr(QueuedMessageId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
  /**
   * Whether it was never handed to the Harness and went back to wait as a Queued Message, under its
   * id: the Session Record keeps it, and no view shows it.
   */
  backInQueue: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false)),
  ),
  /** Whether it waited as a Queued Message, and its Turn failed before it reached the Harness. */
  notSent: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false)),
  ),
}) {}

/**
 * What DM Bench itself hands a Harness to have it go on with a Turn that DM Bench's stop cut. It starts
 * a Turn as a message of the user's does, and is none of his.
 */
export class ContinuationMessage extends Schema.TaggedClass<
  ContinuationMessage,
  { readonly brand: unique symbol }
>()("ContinuationMessage", {
  /** As the Harness was handed it. */
  text: Schema.String,
}) {}

/** The text of a Harness's answer, as far as it has arrived. */
export class AnswerText extends Schema.TaggedClass<AnswerText, { readonly brand: unique symbol }>()(
  "AnswerText",
  {
    text: Schema.String,
  },
) {}

/** A Harness's thinking, as far as it has arrived; empty where the Harness shows none of it. */
export class Thinking extends Schema.TaggedClass<Thinking, { readonly brand: unique symbol }>()(
  "Thinking",
  {
    text: Schema.String,
  },
) {}

export class ToolCall extends Schema.TaggedClass<ToolCall, { readonly brand: unique symbol }>()(
  "ToolCall",
  {
    /** The tool's name, as the Harness names it. */
    tool: Schema.String,
    /** What the tool was asked, in a few words, such as a command or a file's path. */
    asked: Schema.String,
    /** The tool's result, or the reason it was refused, once there is one. */
    result: Schema.NullOr(Schema.String),
    /** Whether the call was refused when the Harness asked whether it may run. */
    refused: Schema.Boolean,
  },
) {}

export const BackgroundTaskKind = Schema.Literals(["command", "subagent", "workflowRun", "watch"]);
export type BackgroundTaskKind = typeof BackgroundTaskKind.Type;

/**
 * Work a Harness started that goes on beside the Turn that started it and can go on after it.
 * It is open while it runs; it belongs to the Turn that started it and stays open after that
 * Turn's end.
 */
export class BackgroundTask extends Schema.TaggedClass<
  BackgroundTask,
  { readonly brand: unique symbol }
>()("BackgroundTask", {
  kind: BackgroundTaskKind,
  /** Its title, in the Harness's words. */
  title: Schema.String,
  /** What it was asked, cut short, such as a command. */
  asked: Schema.String,
  /** The Session Item of the tool call that started it, or null when the Harness named none. */
  toolCall: Schema.NullOr(SessionItemId),
  /** What it is doing now, in the Harness's words, or null where the Harness does not say. */
  activity: Schema.NullOr(Schema.String),
  /** The Harness's own line about it at its end, or null until it gives one. */
  endLine: Schema.NullOr(Schema.String),
  /** How long it ran, in milliseconds, as the Harness says at its end; null until then. */
  ranForMillis: Schema.NullOr(Schema.Finite),
  /**
   * When it started, by the Harness Adapter's clock as the Harness reported it started; null
   * where that is not known.
   */
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}) {}

export const TodoStatus = Schema.Literals(["open", "inProgress", "done"]);
export type TodoStatus = typeof TodoStatus.Type;

export class Todo extends Schema.Class<Todo, { readonly brand: unique symbol }>("Todo")({
  /** The Harness Adapter's own text for the todo, which no other code reads. */
  id: Schema.String,
  /** The todo, in the Harness's words. */
  text: Schema.String,
  status: TodoStatus,
}) {}

/**
 * The todo list of the Harness's main agent as it stands after a change, whole, in the
 * Harness's order. The Session's todo list is the newest such Session Item.
 */
export class TodoList extends Schema.TaggedClass<TodoList, { readonly brand: unique symbol }>()(
  "TodoList",
  {
    todos: Schema.Array(Todo),
  },
) {}

/**
 * The Harness compacted its conversation: it replaced what came before with a summary of its own.
 */
export class Compaction extends Schema.TaggedClass<Compaction, { readonly brand: unique symbol }>()(
  "Compaction",
  {
    /** Whether the user's command compacted it, or the Harness did by itself. */
    by: Schema.Literals(["user", "harness"]),
    /** Null where the Harness does not say it. */
    tokensBefore: Schema.NullOr(Schema.Int),
    /** Null where the Harness does not say it. */
    tokensAfter: Schema.NullOr(Schema.Int),
  },
) {}

/**
 * The Harness did not confirm the user's answer to a Harness Request, which keeps the answer and stays
 * closed: its Harness Adapter could not hand it over, or gave no word of it before its stream ended.
 */
export class AnswerUnconfirmed extends Schema.TaggedClass<
  AnswerUnconfirmed,
  { readonly brand: unique symbol }
>()("AnswerUnconfirmed", {
  /** The Session Item of the Harness Request. */
  request: SessionItemId,
}) {}

/**
 * A Session Item of a kind this DM Bench does not know, such as one a newer DM Bench saved,
 * kept by the tag of its kind. No view draws it.
 */
export class OtherKind extends Schema.TaggedClass<OtherKind, { readonly brand: unique symbol }>()(
  "OtherKind",
  {
    kind: Schema.String,
  },
) {}

const knownKinds = [
  UserMessage,
  ContinuationMessage,
  AnswerText,
  Thinking,
  ToolCall,
  HarnessRequest,
  BackgroundTask,
  TodoList,
  Compaction,
  AnswerUnconfirmed,
] as const;

const knownTags: ReadonlySet<string> = new Set([
  ...knownKinds.map((kind) => kind.identifier),
  OtherKind.identifier,
]);

const UnknownKind = Schema.Struct({
  _tag: Schema.String.check(
    Schema.makeFilter((tag: string) => !knownTags.has(tag) || `${tag} is a known kind`, {
      expected: `a kind other than ${[...knownTags].join(", ")}`,
    }),
  ),
}).pipe(
  Schema.decodeTo(
    OtherKind,
    SchemaTransformation.transform({
      decode: ({ _tag }) => ({ _tag: "OtherKind" as const, kind: _tag }),
      encode: ({ kind }) => ({ _tag: kind }),
    }),
  ),
);

/** The kinds of Session Item: one list in the Core (ADR 0031). */
export const ItemContent = Schema.Union([...knownKinds, UnknownKind]);
export type ItemContent = typeof ItemContent.Type;

/**
 * The subagent that made a Session Item, and that subagent's parent. A subagent is named by
 * the id of the Session Item that started it, the tool call of its parent; the parent is the
 * subagent that made that tool call, or null when the Harness's main agent did.
 */
export class ItemSubagent extends Schema.Class<ItemSubagent, { readonly brand: unique symbol }>(
  "ItemSubagent",
)({
  id: SessionItemId,
  parent: Schema.NullOr(SessionItemId),
}) {}

export class SessionItem extends Schema.Class<SessionItem, { readonly brand: unique symbol }>(
  "SessionItem",
)({
  id: SessionItemId,
  /** The Harness's own id for what this Session Item is, when it named one. */
  rawId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(TurnId),
  /** How it closed, or null while it is open. */
  closing: Schema.NullOr(ItemClosing),
  position: Schema.Int,
  /** The subagent that made it, or null when the Harness's main agent or the user did. */
  subagent: Schema.NullOr(ItemSubagent),
  content: ItemContent,
}) {}

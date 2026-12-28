import { Effect, Schema, SchemaTransformation } from "effect";
import { SessionItemId, TurnId } from "./ids.ts";
import { StoredImage } from "./images.ts";
import { HarnessRequest } from "./requests.ts";

/**
 * How a Session Item closed: as completed or failed, interrupted when its Turn ended before
 * it finished, or cancelled when DM Bench closed it at its next start.
 */
export const ItemClosing = Schema.Literals(["completed", "failed", "interrupted", "cancelled"]);
export type ItemClosing = typeof ItemClosing.Type;

/**
 * A message the user sent, with the access that sent it: its text, empty for a message of
 * images alone, and its images, each as the Host stored it, in the order they were attached.
 */
export class UserMessage extends Schema.TaggedClass<
  UserMessage,
  { readonly brand: unique symbol }
>()("UserMessage", {
  text: Schema.String,
  sentBy: Schema.String,
  images: Schema.Array(StoredImage).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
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

/** A tool call of a Harness: the tool, what it was asked, and its result once it has one. */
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

/** What kind of work a Background Task is: a command, a subagent, a workflow run or a watch. */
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
   * where that is not known, as for a task saved before DM Bench kept it.
   */
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}) {}

/** Whether a todo is open, in progress or done. */
export const TodoStatus = Schema.Literals(["open", "inProgress", "done"]);
export type TodoStatus = typeof TodoStatus.Type;

/** One todo of a Harness's todo list. */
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
 * The Harness compacted its conversation: it replaced what came before with a summary of its own,
 * by the user's command or by itself, with the tokens the conversation held before and after,
 * where the Harness says them.
 */
export class Compaction extends Schema.TaggedClass<Compaction, { readonly brand: unique symbol }>()(
  "Compaction",
  {
    /** Whether the user's command compacted it, or the Harness did by itself. */
    by: Schema.Literals(["user", "harness"]),
    tokensBefore: Schema.NullOr(Schema.Int),
    tokensAfter: Schema.NullOr(Schema.Int),
  },
) {}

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
  AnswerText,
  Thinking,
  ToolCall,
  HarnessRequest,
  BackgroundTask,
  TodoList,
  Compaction,
] as const;

const knownTags: ReadonlySet<string> = new Set([
  ...knownKinds.map((kind) => kind.identifier),
  OtherKind.identifier,
]);

const UnknownKind = Schema.Struct({
  _tag: Schema.String.check(
    Schema.makeFilter((tag: string) => !knownTags.has(tag) || `${tag} is a known kind`),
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
  /** Its place in the order of its Session's items. */
  position: Schema.Int,
  /** The subagent that made it, or null when the Harness's main agent or the user did. */
  subagent: Schema.NullOr(ItemSubagent),
  content: ItemContent,
}) {}

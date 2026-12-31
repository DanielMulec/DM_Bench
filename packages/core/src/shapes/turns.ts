import { Effect, Schema } from "effect";
import { SessionItemId, TurnId } from "./ids.ts";
import { MessageImagesRefusal } from "./refusals.ts";
import { PermissionMode } from "./settings.ts";
import { TurnChanges, TurnSnapshots } from "./snapshots.ts";

/**
 * Why a Turn ended: the Harness completed it, it failed, it was interrupted, as when the user
 * stopped it, or DM Bench stopped while it ran and ended it at its next start.
 */
export const TurnEndReason = Schema.Literals(["completed", "failed", "interrupted", "hostStopped"]);
export type TurnEndReason = typeof TurnEndReason.Type;

/** What stopped a Turn: the Harness is not installed, or cannot be found where it is looked for. */
export class HarnessMissing extends Schema.TaggedClass<
  HarnessMissing,
  { readonly brand: unique symbol }
>()("HarnessMissing", {}) {}

export class NotSignedIn extends Schema.TaggedClass<
  NotSignedIn,
  { readonly brand: unique symbol }
>()("NotSignedIn", {}) {}

/** What stopped a Turn: the account reached a usage limit of the Harness, until it resets. */
export class UsageLimit extends Schema.TaggedClass<UsageLimit, { readonly brand: unique symbol }>()(
  "UsageLimit",
  {
    /** When the limit resets, as the Harness reported it. */
    resetsAt: Schema.DateTimeUtcFromMillis,
  },
) {}

/** What stopped a Turn: the Harness no longer has the Harness Conversation the Turn resumed. */
export class ConversationGone extends Schema.TaggedClass<
  ConversationGone,
  { readonly brand: unique symbol }
>()("ConversationGone", {}) {}

/**
 * What stopped a Turn that failed, when its Harness Adapter knew it: one of the four reasons
 * the interface has a notice for, each with the way out.
 */
export const StopReason = Schema.Union([HarnessMissing, NotSignedIn, UsageLimit, ConversationGone]);
export type StopReason = typeof StopReason.Type;

/** A command DM Bench holds back, by its name without the slash. */
export class HeldBack extends Schema.TaggedClass<HeldBack, { readonly brand: unique symbol }>()(
  "HeldBack",
  { command: Schema.String },
) {}

/** The Harness does not report that it can run the Session's Permission Mode with the picks. */
export class ModeNotRunnable extends Schema.TaggedClass<
  ModeNotRunnable,
  { readonly brand: unique symbol }
>()("ModeNotRunnable", { permissionMode: PermissionMode }) {}

/** The Harness Adapter does not declare the Harness Option, or the value picked of it. */
export class OptionNotDeclared extends Schema.TaggedClass<
  OptionNotDeclared,
  { readonly brand: unique symbol }
>()("OptionNotDeclared", { option: Schema.String }) {}

export class PlanNotDeclared extends Schema.TaggedClass<
  PlanNotDeclared,
  { readonly brand: unique symbol }
>()("PlanNotDeclared", {}) {}

export class ImagesNotRead extends Schema.TaggedClass<
  ImagesNotRead,
  { readonly brand: unique symbol }
>()("ImagesNotRead", { refusal: MessageImagesRefusal }) {}

/** Why no Harness can be handed a Queued Message as it was sent (#103). */
export const NotSentReason = Schema.Union([
  HeldBack,
  ModeNotRunnable,
  OptionNotDeclared,
  PlanNotDeclared,
  ImagesNotRead,
]);
export type NotSentReason = typeof NotSentReason.Type;

export class TurnEnd extends Schema.Class<TurnEnd, { readonly brand: unique symbol }>("TurnEnd")({
  at: Schema.DateTimeUtcFromMillis,
  reason: TurnEndReason,
  /** The Harness's own words on why the Turn ended, when it gave any. */
  message: Schema.NullOr(Schema.String),
  /** What stopped the Turn, when its Harness Adapter knew it; null for every other end. */
  stopReason: Schema.NullOr(StopReason).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  /** Why the Host handed the Queued Message the Turn is for to no Harness; null for every other end. */
  notSent: Schema.NullOr(NotSentReason).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
}) {}

export class TurnConversation extends Schema.Class<
  TurnConversation,
  { readonly brand: unique symbol }
>("TurnConversation")({
  /** DM Bench's own id of the Harness Conversation, the same for every Turn that ran on it. */
  id: Schema.String,
  /** The Harness Adapter's id. */
  harness: Schema.String,
  /** The Harness's own id of the conversation, once the Harness has named it. */
  conversationId: Schema.NullOr(Schema.String),
}) {}

/**
 * The usage totals a Harness reported for a Turn (ADR 0026). Every count of tokens but
 * `otherTokens` is the main agent's.
 */
export class TurnUsage extends Schema.Class<TurnUsage, { readonly brand: unique symbol }>(
  "TurnUsage",
)({
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  /** Input tokens read from the Model's cache. */
  cacheReadTokens: Schema.Int,
  /** Input tokens written to the Model's cache. */
  cacheWriteTokens: Schema.Int,
  models: Schema.Array(Schema.String),
  /** The tokens of all work beside the main agent's, or null when the Harness did not say. */
  otherTokens: Schema.NullOr(Schema.Int),
}) {}

/**
 * A Turn the Harness started by itself, with no message of the user's: with the Background
 * Task whose end or notice opened it, or null when the Harness did not tell which.
 */
export class HarnessStarted extends Schema.Class<HarnessStarted, { readonly brand: unique symbol }>(
  "HarnessStarted",
)({
  task: Schema.NullOr(SessionItemId),
}) {}

export class Turn extends Schema.Class<Turn, { readonly brand: unique symbol }>("Turn")({
  id: TurnId,
  conversation: TurnConversation,
  startedAt: Schema.DateTimeUtcFromMillis,
  /** How the Turn ended, or null while it runs. */
  end: Schema.NullOr(TurnEnd),
  /** Whether the user stopped it and its end is still to come. */
  stopping: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(false))),
  /** The usage totals the Harness reported, or null when it reported none. */
  usage: Schema.NullOr(TurnUsage),
  /** The Turn's Snapshots or why it lacks them; null for a Turn saved before DM Bench made any. */
  snapshots: Schema.NullOr(TurnSnapshots).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  /** The list of the Turn's changes, once both its Snapshots are there; null without it. */
  changes: Schema.NullOr(TurnChanges).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  /**
   * How the Harness started the Turn by itself; null for a Turn a message of the user's started.
   */
  harnessStarted: Schema.NullOr(HarnessStarted).pipe(
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
  /**
   * The Permission Mode the Turn runs in: the Session's as a message of the user's started it, the
   * one of the Turn before it on its Harness for a Turn the Harness started by itself, and the one
   * the Harness took for an approved plan; null while it is not known, and for a Turn saved before.
   */
  permissionMode: Schema.NullOr(PermissionMode).pipe(
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
}) {}

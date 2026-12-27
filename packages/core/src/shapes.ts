/**
 * The message shapes of the connection between a Client and the Host: declared once and
 * checked on both sides.
 */
import { Effect, Schema, SchemaTransformation } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

/**
 * The version of the connection. A Client and a Host of different versions refuse each other.
 * Version 2 brought the Host's id and the date of each Session's newest change, version 3 the
 * Session Records: opening a Session and sending a message, version 4 a Turn's usage totals,
 * the id of its Harness Conversation and the end of a Turn that DM Bench's stop cut, version 5
 * thinking, tool calls and the subagent of a Session Item, version 6 stopping a running Turn,
 * version 7 the Harness Request and answering it, version 8 what stopped a Turn and the
 * Harness's install command, sign-in command and setting for how long it keeps its
 * conversations, version 9 what a Session is set to: its Permission Mode and Plan, as a stream
 * of its own, and changing it, version 10 the Harness Request's question and plan approval
 * variants and their answers, version 11 the Harness Options: what the Harness Adapter
 * declares of them, the Session's picks, the Permission Modes the picks cannot run, and
 * picking, version 12 the Harness's Capabilities, a message sent into a running Turn, and the
 * refusal of a Slash Command while a Turn runs, version 13 the list of Projects and Sessions
 * as a subscription of its own, in place of the one-time listing, with each Session's title
 * and last activity, version 14 each Session's state on its row: working, waiting for the user
 * with its oldest open Harness Request, or idle, version 15 renaming a Session, version 16
 * how and when a Session's newest Turn ended and when the user last saw it, on its row, and
 * telling the Host that a Session was seen, version 17 DM Bench's own settings, with whether
 * notifications are on, as a subscription of their own, and changing one, version 18
 * deleting a Session, a Session gone from the list, and a Session's own subscription that
 * ends with "not found", version 19 the detail of a permission: what the tool call will do in
 * full, version 20 the change a permission's tool call will make to a file, line by line.
 */
export const connectionVersion = 20;

/** The path on the Host's port where the connection is opened. */
export const connectionPath = "/connection";

/** The subprotocol that carries the connection's version. */
export const versionProtocol = (version: number): string => `dm-bench.${version}`;

/** The prefix of the subprotocol that carries a Client's access when the connection opens. */
export const accessProtocolPrefix = "dm-bench-access.";

/** The header that carries a Client's access on every request. */
export const accessHeader = "dm-bench-access";

/** The close code with which the Host refuses a Client of another version. */
export const versionMismatchCloseCode = 4001;

/** The Host's own id, made once for its Data Folder. */
export const HostId = Schema.String.pipe(Schema.brand("HostId"));
export type HostId = typeof HostId.Type;

export const ProjectId = Schema.String.pipe(Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

export class Project extends Schema.Class<Project, { readonly brand: unique symbol }>("Project")({
  id: ProjectId,
  folder: Schema.String,
}) {}

export class Session extends Schema.Class<Session, { readonly brand: unique symbol }>("Session")({
  id: SessionId,
  projectId: ProjectId,
  /** The number of the Session's newest saved change, 0 while it has none. */
  newestChange: Schema.Int,
  /**
   * When the Session last changed, by the Host's clock. The Host keeps these dates rising,
   * so that of two Sessions the one that changed later always has the later date.
   */
  changedAt: Schema.DateTimeUtcFromMillis,
}) {}

/**
 * DM Bench's own Permission Modes: how much a Harness may do without asking the user. Each
 * Harness Adapter turns them into its Harness's own modes; the interface names them in its
 * own words.
 */
export const PermissionMode = Schema.Literals([
  "askForApproval",
  "acceptEdits",
  "approveForMe",
  "fullAccess",
]);
export type PermissionMode = typeof PermissionMode.Type;

/** The id of the Harness Option for the Model, one of the two every Harness has. */
export const modelOption = "model";

/** The id of the Harness Option for the thinking level, one of the two every Harness has. */
export const thinkingLevelOption = "thinkingLevel";

/** A value a Harness Option can take: its id and the name the Harness gives it. */
export class OptionValue extends Schema.Class<OptionValue, { readonly brand: unique symbol }>(
  "OptionValue",
)({
  /** The Harness's own id of the value, which a Turn hands to the Harness. */
  id: Schema.String,
  /** The Harness's own name of the value, as the interface shows it. */
  name: Schema.String,
}) {}

/**
 * A setting of a Harness that its Harness Adapter declares, with its possible values in the
 * Harness's order. Beside them the interface offers Default, which hands the Harness nothing.
 */
export class HarnessOption extends Schema.Class<HarnessOption, { readonly brand: unique symbol }>(
  "HarnessOption",
)({
  /** `modelOption`, `thinkingLevelOption`, or the id of an option of the Harness's own. */
  id: Schema.String,
  /**
   * The Harness's own name of the option, when it gives one; the interface has its own words
   * for the Model and the thinking level.
   */
  name: Schema.NullOr(Schema.String),
  values: Schema.Array(OptionValue),
}) {}

/**
 * A Session's picks of Harness Options: for each option that has a pick, the id of the value
 * picked. An option without a pick is on Default.
 */
export const OptionPicks = Schema.Record(Schema.String, Schema.String);
export type OptionPicks = typeof OptionPicks.Type;

/**
 * What a Session is set to: its Permission Mode, whether Plan is on, and its picks of the
 * Harness Options of its Harness.
 */
export class SessionSettings extends Schema.Class<
  SessionSettings,
  { readonly brand: unique symbol }
>("SessionSettings")({
  permissionMode: PermissionMode,
  /** Whether Plan is on: the Harness plans first and changes nothing. */
  plan: Schema.Boolean,
  picks: OptionPicks.pipe(Schema.withConstructorDefault(Effect.succeed({}))),
}) {}

/**
 * What the Harness Adapter declares that a Session can be set to: its Permission Modes, in
 * its order, whether it has Plan, and the Harness Options for the Session's picks, with the
 * Permission Modes the Harness does not report it can run with them. With no Harness Adapter,
 * nothing is declared, and no Harness Option while the Harness has not said what it has.
 */
export class HarnessDeclarations extends Schema.Class<
  HarnessDeclarations,
  { readonly brand: unique symbol }
>("HarnessDeclarations")({
  permissionModes: Schema.Array(PermissionMode),
  plan: Schema.Boolean,
  options: Schema.Array(HarnessOption).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
  /** Of the declared Permission Modes, those the Harness does not report it can run with the picks. */
  unsupportedModes: Schema.Array(PermissionMode).pipe(
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
}) {}

/**
 * What a Client gets of what a Session is set to: the settings together with what the
 * Harness Adapter declares, sent again whenever either changes.
 */
export class SettingsOfSession extends Schema.Class<
  SettingsOfSession,
  { readonly brand: unique symbol }
>("SettingsOfSession")({
  settings: SessionSettings,
  declared: HarnessDeclarations,
}) {}

/** The id of a Session Item, unique within its Session. */
export const SessionItemId = Schema.String.pipe(Schema.brand("SessionItemId"));
export type SessionItemId = typeof SessionItemId.Type;

export const TurnId = Schema.String.pipe(Schema.brand("TurnId"));
export type TurnId = typeof TurnId.Type;

/**
 * How a Session Item closed: as completed or failed, interrupted when its Turn ended before
 * it finished, or cancelled when DM Bench closed it at its next start.
 */
export const ItemClosing = Schema.Literals(["completed", "failed", "interrupted", "cancelled"]);
export type ItemClosing = typeof ItemClosing.Type;

/** A message the user sent, with the access that sent it. */
export class UserMessage extends Schema.TaggedClass<
  UserMessage,
  { readonly brand: unique symbol }
>()("UserMessage", {
  text: Schema.String,
  sentBy: Schema.String,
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

/** An answer to a permission: the Harness runs the tool call with the input it gave. */
export class Allow extends Schema.TaggedClass<Allow, { readonly brand: unique symbol }>()(
  "Allow",
  {},
) {}

/**
 * An answer to a permission: the Harness does not run the tool call and is told that the user
 * denied it, with the user's words when there are any.
 */
export class Deny extends Schema.TaggedClass<Deny, { readonly brand: unique symbol }>()("Deny", {
  words: Schema.NullOr(Schema.String),
}) {}

/**
 * An answer to a plan approval: the Harness carries the plan out, in the Session's Permission
 * Mode, and the Session's Plan is turned off.
 */
export class Approve extends Schema.TaggedClass<Approve, { readonly brand: unique symbol }>()(
  "Approve",
  {},
) {}

/**
 * An answer to a plan approval: the Harness does not carry the plan out, stays in its plan
 * mode and plans again, told the user's words when there are any.
 */
export class KeepPlanning extends Schema.TaggedClass<
  KeepPlanning,
  { readonly brand: unique symbol }
>()("KeepPlanning", {
  words: Schema.NullOr(Schema.String),
}) {}

/** The answer to one question: the labels of the options the user picked. */
export class PickedOptions extends Schema.TaggedClass<
  PickedOptions,
  { readonly brand: unique symbol }
>()("PickedOptions", {
  labels: Schema.Array(Schema.String),
}) {}

/** The answer to one question: the user's own text, in place of an option. */
export class OwnAnswer extends Schema.TaggedClass<OwnAnswer, { readonly brand: unique symbol }>()(
  "OwnAnswer",
  {
    text: Schema.String,
  },
) {}

/** The answer to one question of a question request. */
export const QuestionAnswer = Schema.Union([PickedOptions, OwnAnswer]);
export type QuestionAnswer = typeof QuestionAnswer.Type;

/**
 * An answer to a question request: one answer for every question it holds, in their order.
 * The Harness goes on with the answers.
 */
export class QuestionAnswers extends Schema.TaggedClass<
  QuestionAnswers,
  { readonly brand: unique symbol }
>()("QuestionAnswers", {
  answers: Schema.Array(QuestionAnswer),
}) {}

/** The answers a permission offers. */
export const PermissionAnswer = Schema.Union([Allow, Deny]);
export type PermissionAnswer = typeof PermissionAnswer.Type;

/** The answers a plan approval offers. */
export const PlanAnswer = Schema.Union([Approve, KeepPlanning]);
export type PlanAnswer = typeof PlanAnswer.Type;

/**
 * An answer a Client gives to a Harness Request. Each variant of a Harness Request offers some
 * of them; the Host refuses one the request does not offer.
 */
export const RequestAnswer = Schema.Union([Allow, Deny, Approve, KeepPlanning, QuestionAnswers]);
export type RequestAnswer = typeof RequestAnswer.Type;

/** One line of a change to a file: kept as it was, added, or removed, with its text. */
export class ChangedLine extends Schema.Class<ChangedLine, { readonly brand: unique symbol }>(
  "ChangedLine",
)({
  sign: Schema.Literals([" ", "+", "-"]),
  /** The line's text, without its end of line. */
  text: Schema.String.check(
    Schema.makeFilter((line: string) => !line.includes("\n") || "a line holds no end of line"),
  ),
}) {}

// A line's number in a file, from 1; 0 before the first line, where a new file starts.
const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

// How many lines.
const LineCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * One run of lines of a change to a file, with the number of its first line in the file before
 * the change and after it; null when the Harness Adapter does not know where in the file the
 * run is.
 */
export class ChangeHunk extends Schema.Class<ChangeHunk, { readonly brand: unique symbol }>(
  "ChangeHunk",
)({
  oldStart: Schema.NullOr(LineNumber),
  newStart: Schema.NullOr(LineNumber),
  lines: Schema.Array(ChangedLine),
}) {}

/**
 * The change a tool call will make to one file, as runs of lines: the file's path as the tool
 * call names it, how many lines the whole change adds and removes, whether lines were left off
 * after the last run, as a long change is cut short, and whether the change is made at every
 * place in the file where its old lines stand, of which the runs show one.
 */
export class FileChange extends Schema.Class<FileChange, { readonly brand: unique symbol }>(
  "FileChange",
)({
  path: Schema.String,
  hunks: Schema.Array(ChangeHunk),
  added: LineCount,
  removed: LineCount,
  cut: Schema.Boolean,
  everyOccurrence: Schema.Boolean,
}) {}

/**
 * A Harness Request's permission variant: the Harness asks whether a tool call may run. It
 * offers Allow and Deny.
 */
export class Permission extends Schema.TaggedClass<Permission, { readonly brand: unique symbol }>()(
  "Permission",
  {
    /** The tool's name, as the Harness names it. */
    tool: Schema.String,
    /** What the tool was asked, in a few words, as on its tool call. */
    asked: Schema.String,
    /**
     * What the tool call will do, as the Harness gave it, such as the content a file write puts
     * in the file or a command in full, cut short with a mark when it is long; null when the
     * Harness Adapter has nothing to show for the tool. A permission saved before it existed
     * has none.
     */
    detail: Schema.NullOr(Schema.String).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(null)),
      Schema.withConstructorDefault(Effect.succeed(null)),
    ),
    /**
     * The change the tool call will make to a file, line by line, cut short when long, when the
     * tool writes or edits one file; null otherwise. A permission saved before it existed has
     * none.
     */
    change: Schema.NullOr(FileChange).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(null)),
      Schema.withConstructorDefault(Effect.succeed(null)),
    ),
    /** The Session Item of the tool call the request is about. */
    toolCall: SessionItemId,
    /** The Harness's own sentence for what it asks, when it gives one. */
    sentence: Schema.NullOr(Schema.String),
    /** The Harness's own reason for asking, when it gives one. */
    reason: Schema.NullOr(Schema.String),
    /** The path that made the Harness ask, when it names one. */
    blockedPath: Schema.NullOr(Schema.String),
    /** The user's answer, once given. */
    answer: Schema.NullOr(PermissionAnswer),
  },
) {}

/** One option of a question: what the user picks it by, and what it means. */
export class QuestionOption extends Schema.Class<QuestionOption, { readonly brand: unique symbol }>(
  "QuestionOption",
)({
  label: Schema.String,
  description: Schema.String,
}) {}

/** One question of a question request, in the Harness's own words. */
export class AskedQuestion extends Schema.Class<AskedQuestion, { readonly brand: unique symbol }>(
  "AskedQuestion",
)({
  /** The question itself. */
  text: Schema.String,
  /** A short header for it. */
  header: Schema.String,
  options: Schema.Array(QuestionOption),
  /** Whether several options may be picked. */
  multiSelect: Schema.Boolean,
}) {}

/**
 * A Harness Request's question variant: the Harness asks the user one or more questions. It
 * offers one answer for every question: one option, several where the question allows them,
 * or the user's own text.
 */
export class Question extends Schema.TaggedClass<Question, { readonly brand: unique symbol }>()(
  "Question",
  {
    questions: Schema.Array(AskedQuestion),
    /** The Session Item of the Harness's tool call that asks. */
    toolCall: SessionItemId,
    /** The user's answers, once given. */
    answer: Schema.NullOr(QuestionAnswers),
  },
) {}

/**
 * A Harness Request's plan approval variant: the Harness presents a plan before it changes
 * anything. It offers Approve and Keep planning.
 */
export class PlanApproval extends Schema.TaggedClass<
  PlanApproval,
  { readonly brand: unique symbol }
>()("PlanApproval", {
  /** The plan, in Markdown; empty when the Harness presented none. */
  plan: Schema.String,
  /** The Session Item of the Harness's tool call that presents the plan. */
  toolCall: SessionItemId,
  /** The user's answer, once given. */
  answer: Schema.NullOr(PlanAnswer),
}) {}

/**
 * Something the Harness waits on until the user answers it. It is open while the Harness
 * waits, completed with the answer recorded in it, interrupted when its Turn ended first, and
 * cancelled when DM Bench closed it at its next start.
 */
export class HarnessRequest extends Schema.TaggedClass<
  HarnessRequest,
  { readonly brand: unique symbol }
>()("HarnessRequest", {
  /** What the Harness asks, by variant. */
  request: Schema.Union([Permission, Question, PlanApproval]),
}) {}

/**
 * Whether the variant of a Harness Request takes an answer of that kind: a permission Allow
 * and Deny, a question its answers, a plan approval Approve and Keep planning. Whether the
 * answers fit a question's questions is checked beside it.
 */
export const takesKindOf = (request: HarnessRequest["request"], answer: RequestAnswer): boolean => {
  switch (request._tag) {
    case "Permission":
      return Schema.is(PermissionAnswer)(answer);
    case "Question":
      return Schema.is(QuestionAnswers)(answer);
    case "PlanApproval":
      return Schema.is(PlanAnswer)(answer);
  }
};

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

// The kinds this DM Bench knows.
const knownKinds = [UserMessage, AnswerText, Thinking, ToolCall, HarnessRequest] as const;

// The tags the known kinds are saved and sent under, and the one a kind this DM Bench does
// not know is held under.
const knownTags: ReadonlySet<string> = new Set([
  ...knownKinds.map((kind) => kind.identifier),
  OtherKind.identifier,
]);

// A kind this DM Bench does not know, saved and sent under its own tag.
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

/** The kinds of Session Item: one list in the Core (ADR 0010). */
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

/** What stopped a Turn: the Harness is not signed in. */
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

export class TurnEnd extends Schema.Class<TurnEnd, { readonly brand: unique symbol }>("TurnEnd")({
  at: Schema.DateTimeUtcFromMillis,
  reason: TurnEndReason,
  /** The Harness's own words on why the Turn ended, when it gave any. */
  message: Schema.NullOr(Schema.String),
  /** What stopped the Turn, when its Harness Adapter knew it; null for every other end. */
  stopReason: Schema.NullOr(StopReason).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
}) {}

/** The Harness Conversation a Turn ran on. */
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
 * The usage totals a Harness reported for a Turn (ADR 0026): the main agent's tokens, the
 * names of the Models that worked, and one figure for all other work, such as subagents.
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

export class Turn extends Schema.Class<Turn, { readonly brand: unique symbol }>("Turn")({
  id: TurnId,
  conversation: TurnConversation,
  startedAt: Schema.DateTimeUtcFromMillis,
  /** How the Turn ended, or null while it runs. */
  end: Schema.NullOr(TurnEnd),
  /** The usage totals the Harness reported, or null when it reported none. */
  usage: Schema.NullOr(TurnUsage),
}) {}

/** The whole of a Session as saved, with the number of its newest change in `session`. */
export class WholeSession extends Schema.TaggedClass<
  WholeSession,
  { readonly brand: unique symbol }
>()("WholeSession", {
  session: Session,
  items: Schema.Array(SessionItem),
  turns: Schema.Array(Turn),
}) {}

/**
 * One saved change of a Session: its number, one more than the change before it within the
 * Session, and the whole of what it changed, as saved.
 */
export class SessionChange extends Schema.TaggedClass<
  SessionChange,
  { readonly brand: unique symbol }
>()("SessionChange", {
  number: Schema.Int,
  items: Schema.Array(SessionItem),
  turns: Schema.Array(Turn),
}) {}

/** What opening a Session streams: the whole Session first, then every later change. */
export const SessionUpdate = Schema.Union([WholeSession, SessionChange]);
export type SessionUpdate = typeof SessionUpdate.Type;

/**
 * Something a Harness can do, as its Harness Adapter declares it: take a message while a Turn
 * runs, into that Turn.
 */
export const Capability = Schema.Literals(["messageWhileTurnRuns"]);
export type Capability = typeof Capability.Type;

/**
 * Whether a message starts with a Slash Command: its first word is a `/` followed by
 * a name with no further slash, such as `/compact`, where a path such as `/Users/someone/file`
 * is an ordinary message. Such a message is not sent into a running Turn.
 */
export const startsWithSlashCommand = (message: string): boolean =>
  /^\/[^\s/]+(?:\s|$)/u.test(message.trimStart());

/**
 * The Harness the Host drives, as its Harness Adapter describes it for the interface: its
 * name, its Capabilities, and the words the interface's notices need, which only the Harness
 * Adapter knows.
 */
export class HarnessDescription extends Schema.Class<
  HarnessDescription,
  { readonly brand: unique symbol }
>("HarnessDescription")({
  name: Schema.String,
  /** The command that installs the Harness, which the user runs in a terminal. */
  installCommand: Schema.String,
  /** The command that signs the Harness in, which the user runs in a terminal. */
  signInCommand: Schema.String,
  /** The name of the Harness's setting that decides how long it keeps its conversations. */
  conversationRetentionSetting: Schema.String,
  /** What the Harness can do, as its Harness Adapter declares it. */
  capabilities: Schema.Array(Capability).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
}) {}

export class HostDescription extends Schema.Class<
  HostDescription,
  { readonly brand: unique symbol }
>("HostDescription")({
  id: HostId,
  /** The Harness that sending a message reaches, or null when no Harness Adapter is there. */
  harness: Schema.NullOr(HarnessDescription),
}) {}

/**
 * A Session's state, read from its Session Record: waiting for the user while a Harness
 * Request of it is open, working while a Turn of it runs, otherwise idle. The Host works out
 * no mark from it; the Client does.
 */
export const SessionState = Schema.Literals(["idle", "working", "waitingForUser"]);
export type SessionState = typeof SessionState.Type;

/** How and when a Session's newest Turn that ended ended, as its row carries it. */
export class RowTurnEnd extends Schema.Class<RowTurnEnd, { readonly brand: unique symbol }>(
  "RowTurnEnd",
)({
  turn: TurnId,
  at: Schema.DateTimeUtcFromMillis,
  reason: TurnEndReason,
}) {}

/**
 * A Session's row in the list of Projects and Sessions: light, and drawn without any Session
 * Item. It waits for the user exactly when it names an open Harness Request; a row that says
 * otherwise is refused whole.
 */
export class SessionRow extends Schema.Class<SessionRow, { readonly brand: unique symbol }>(
  "SessionRow",
)(
  Schema.Struct({
    id: SessionId,
    projectId: ProjectId,
    /**
     * The Session's title, its name, or null while it has none, as before its first message;
     * the interface has its own words for a Session without one.
     */
    title: Schema.NullOr(Schema.String),
    state: SessionState,
    /** The Session Item of the Session's oldest open Harness Request, or null while none waits. */
    openRequest: Schema.NullOr(SessionItemId),
    /**
     * The latest of when the Session was started, when the user last sent a message in it and
     * when its newest Turn ended, by the Host's clock. The Host keeps these dates rising, so
     * that of two Sessions the one with the later activity always has the later date.
     */
    lastActivity: Schema.DateTimeUtcFromMillis,
    /** How and when the Session's newest Turn that ended ended, or null while none has. */
    turnEnd: Schema.NullOr(RowTurnEnd),
    /**
     * When the user last saw the Session, by the Host's clock, or null while the user never
     * has. It only moves forward and is the same for every Client.
     */
    lastSeen: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  }).check(
    Schema.makeFilter(
      (row: { readonly state: SessionState; readonly openRequest: SessionItemId | null }) =>
        (row.state === "waitingForUser") === (row.openRequest !== null) ||
        "A row waits for the user exactly when it names an open Harness Request",
    ),
  ),
) {}

/** A Project with the rows of its Sessions, the one with the newest activity first. */
export class ProjectWithSessions extends Schema.Class<
  ProjectWithSessions,
  { readonly brand: unique symbol }
>("ProjectWithSessions")({
  project: Project,
  sessions: Schema.Array(SessionRow),
}) {}

/** The complete list of Projects and Sessions, every Project in the order it was added. */
export class WholeList extends Schema.TaggedClass<WholeList, { readonly brand: unique symbol }>()(
  "WholeList",
  {
    projects: Schema.Array(ProjectWithSessions),
  },
) {}

/** A change of the list: a Project was made for a folder. */
export class ProjectAdded extends Schema.TaggedClass<
  ProjectAdded,
  { readonly brand: unique symbol }
>()("ProjectAdded", {
  project: Project,
}) {}

/** A change of the list: a Session was started, with its first row. */
export class SessionStarted extends Schema.TaggedClass<
  SessionStarted,
  { readonly brand: unique symbol }
>()("SessionStarted", {
  row: SessionRow,
}) {}

/** A change of the list: a Session's row changed, sent as the whole row. */
export class SessionRowChanged extends Schema.TaggedClass<
  SessionRowChanged,
  { readonly brand: unique symbol }
>()("SessionRowChanged", {
  row: SessionRow,
}) {}

/** A change of the list: a Session was deleted, and the list holds it no more. */
export class SessionGone extends Schema.TaggedClass<
  SessionGone,
  { readonly brand: unique symbol }
>()("SessionGone", {
  sessionId: SessionId,
}) {}

/** A change of the list of Projects and Sessions, in the order it was saved. */
export type ListChange = ProjectAdded | SessionStarted | SessionRowChanged | SessionGone;

/**
 * What subscribing to the list streams: the complete list first, which replaces what the
 * Client held, then every later change in the order it was saved.
 */
export const ListUpdate = Schema.Union([
  WholeList,
  ProjectAdded,
  SessionStarted,
  SessionRowChanged,
  SessionGone,
]);
export type ListUpdate = typeof ListUpdate.Type;

/**
 * DM Bench's own settings, which the Host keeps for every Client alike: a device keeps no
 * copy of its own that could differ (ADR 0005).
 */
export class BenchSettings extends Schema.Class<BenchSettings, { readonly brand: unique symbol }>(
  "BenchSettings",
)({
  /** Whether a Client asks for a system notification when a Turn ends or a Harness Request waits. */
  notifications: Schema.Boolean,
}) {}

/** A change of DM Bench's own settings; what it does not name stays as it is. */
export const BenchSettingsChange = Schema.Struct({
  notifications: Schema.optionalKey(Schema.Boolean),
});
export type BenchSettingsChange = typeof BenchSettingsChange.Type;

export class AccessRefused extends Schema.TaggedError<
  AccessRefused,
  { readonly brand: unique symbol }
>()("AccessRefused", {
  message: Schema.String,
}) {}

export class FolderRefused extends Schema.TaggedError<
  FolderRefused,
  { readonly brand: unique symbol }
>()("FolderRefused", {
  folder: Schema.String,
  message: Schema.String,
}) {}

export class SessionNotFound extends Schema.TaggedError<
  SessionNotFound,
  { readonly brand: unique symbol }
>()("SessionNotFound", {
  sessionId: SessionId,
}) {}

/**
 * Why a message was not taken: its id is no UUID, no Harness is there, there is no such
 * Session, a Harness Request waits for its answer in the Session, a Turn is running in the
 * Session and the Harness takes no message while one runs, a Turn is running and the message
 * starts with a Slash Command, or the Session already holds a Session Item with its
 * id.
 */
export const SendRefusal = Schema.Literals([
  "itemIdInvalid",
  "noHarness",
  "sessionNotFound",
  "requestOpen",
  "turnRunning",
  "slashCommandWhileTurnRuns",
  "itemIdTaken",
]);
export type SendRefusal = typeof SendRefusal.Type;

export class SendRefused extends Schema.TaggedError<
  SendRefused,
  { readonly brand: unique symbol }
>()("SendRefused", {
  reason: SendRefusal,
  message: Schema.String,
}) {}

/**
 * Why an answer was not taken: there is no such Session, the Session Item named is no Harness
 * Request of the Session, the request is no longer open, it does not offer that answer, or no
 * Turn waits on it.
 */
export const AnswerRefusal = Schema.Literals([
  "sessionNotFound",
  "requestNotFound",
  "requestNotOpen",
  "answerNotOffered",
  "noTurnWaiting",
]);
export type AnswerRefusal = typeof AnswerRefusal.Type;

export class AnswerRefused extends Schema.TaggedError<
  AnswerRefused,
  { readonly brand: unique symbol }
>()("AnswerRefused", {
  reason: AnswerRefusal,
  message: Schema.String,
}) {}

/**
 * A change of what a Session is set to; what it does not name stays as it is. A pick of null
 * puts its Harness Option back on Default.
 */
export const SettingsChange = Schema.Struct({
  permissionMode: Schema.optionalKey(PermissionMode),
  plan: Schema.optionalKey(Schema.Boolean),
  picks: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
});
export type SettingsChange = typeof SettingsChange.Type;

/**
 * Why a change of what a Session is set to was not taken: there is no such Session, a Turn
 * is running in it, or the Harness Adapter does not declare the value.
 */
export const SettingsRefusal = Schema.Literals(["sessionNotFound", "turnRunning", "notDeclared"]);
export type SettingsRefusal = typeof SettingsRefusal.Type;

export class SettingsRefused extends Schema.TaggedError<
  SettingsRefused,
  { readonly brand: unique symbol }
>()("SettingsRefused", {
  reason: SettingsRefusal,
  message: Schema.String,
}) {}

/** Why a rename was not taken: the title is empty once its whitespace is collapsed, or there is no such Session. */
export const RenameRefusal = Schema.Literals(["titleEmpty", "sessionNotFound"]);
export type RenameRefusal = typeof RenameRefusal.Type;

export class RenameRefused extends Schema.TaggedError<
  RenameRefused,
  { readonly brand: unique symbol }
>()("RenameRefused", {
  reason: RenameRefusal,
  message: Schema.String,
}) {}

export class ProjectNotFound extends Schema.TaggedError<
  ProjectNotFound,
  { readonly brand: unique symbol }
>()("ProjectNotFound", {
  projectId: ProjectId,
}) {}

/** Checks a Client's access before every method. */
export class Access extends RpcMiddleware.Service<Access>()("dm-bench/core/Access", {
  error: AccessRefused,
  requiredForClient: true,
}) {}

export const HostRpcs = RpcGroup.make(
  Rpc.make("DescribeHost", { success: HostDescription }),
  // The complete list of Projects and Sessions, then every later change of it in the order it
  // was saved. It is not continued from a number: a Client subscribes anew and gets it whole.
  Rpc.make("OpenList", { success: ListUpdate, stream: true }),
  // The Project for a folder named by its absolute path on the Host machine, made if the
  // folder is no Project yet. A relative path is refused.
  Rpc.make("ProjectForFolder", {
    payload: { folder: Schema.String },
    success: Project,
    error: FolderRefused,
  }),
  Rpc.make("StartSession", {
    payload: { projectId: ProjectId },
    success: SessionRow,
    error: ProjectNotFound,
  }),
  // The whole Session as saved, then every later saved change in order; it ends with "not
  // found" when the Session is deleted.
  Rpc.make("OpenSession", {
    payload: { sessionId: SessionId },
    success: SessionUpdate,
    error: SessionNotFound,
    stream: true,
  }),
  // Sends a message to a Session under an id its Client made, and starts a Turn with it, or
  // hands it to the Turn that runs, where the Harness takes a message while a Turn runs.
  Rpc.make("SendMessage", {
    payload: { sessionId: SessionId, itemId: SessionItemId, text: Schema.String },
    error: SendRefused,
  }),
  // Stops the Session's running Turn, which ends as interrupted; when no Turn runs, it does
  // nothing.
  Rpc.make("StopTurn", { payload: { sessionId: SessionId } }),
  // Answers a Harness Request of the Session, which the Turn that waits on it takes.
  Rpc.make("AnswerRequest", {
    payload: { sessionId: SessionId, itemId: SessionItemId, answer: RequestAnswer },
    error: AnswerRefused,
  }),
  // What the Session is set to, with what the Harness Adapter declares, then again whenever
  // either changes; it ends with "not found" when the Session is deleted.
  Rpc.make("OpenSessionSettings", {
    payload: { sessionId: SessionId },
    success: SettingsOfSession,
    error: SessionNotFound,
    stream: true,
  }),
  // Changes what the Session is set to, from its next Turn on; what is not named stays.
  Rpc.make("ChangeSessionSettings", {
    payload: { sessionId: SessionId, ...SettingsChange.fields },
    error: SettingsRefused,
  }),
  // Gives the Session the title the user set, with its whitespace collapsed and cut at 200
  // characters, also while a Turn runs; no title the Host makes replaces it. The list tells
  // the row. No Receipt is kept.
  Rpc.make("RenameSession", {
    payload: { sessionId: SessionId, title: Schema.String },
    error: RenameRefused,
  }),
  // Tells the Host that the user sees the Session now, as the Client shows it: with the newest
  // Turn that ended on its row, or none. The Host keeps it as when the Session was last seen,
  // by its own clock, unless a newer Turn has ended meanwhile, which the user has not seen. It
  // keeps no Receipt: telling it twice does no harm.
  Rpc.make("TellSessionSeen", {
    payload: { sessionId: SessionId, endedTurn: Schema.NullOr(TurnId) },
    error: SessionNotFound,
  }),
  // DM Bench's own settings, then again after every change of them, to every Client that
  // subscribed.
  Rpc.make("OpenBenchSettings", { success: BenchSettings, stream: true }),
  // Changes DM Bench's own settings; what is not named stays. A value a setting already has
  // changes nothing and tells nothing. It keeps no Receipt: asking it twice does no harm.
  Rpc.make("ChangeBenchSettings", { payload: BenchSettingsChange.fields }),
  // Deletes the Session from DM Bench for good, once its running Turn is stopped and its
  // Harness Adapter has stopped what it ran. It removes nothing from the Harness's own files
  // and nothing from the Project's folder. A Session the Host does not have, also one deleted
  // before, is no error: nothing is done. No Receipt is kept.
  Rpc.make("DeleteSession", { payload: { sessionId: SessionId } }),
).middleware(Access);

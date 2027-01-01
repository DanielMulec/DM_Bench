import { Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";
import { ChangedTurns } from "./shapes/changed-turns.ts";
import { HostDescription } from "./shapes/harness-description.ts";
import {
  ClientRequestId,
  newClientRequestId,
  ProjectId,
  QueuedMessageId,
  SessionId,
  SessionItemId,
  TurnId,
} from "./shapes/ids.ts";
import { ListUpdate, SessionRow } from "./shapes/list.ts";
import {
  AccessRefused,
  AnswerRefused,
  FolderRefused,
  ProjectNotFound,
  RenameRefused,
  RequestIdUsed,
  SendRefused,
  SessionNotFound,
  SettingsRefused,
} from "./shapes/refusals.ts";
import { RequestAnswer } from "./shapes/answers.ts";
import { ImageId } from "./shapes/images.ts";
import { QueueChangeOutcome, QueueMove, SendNowOutcome } from "./shapes/queue.ts";
import { Project, SessionUpdate } from "./shapes/sessions.ts";
import { ChangesUnavailable, TurnChangeLines } from "./shapes/snapshots.ts";
import {
  BenchSettings,
  BenchSettingsChange,
  SettingsChange,
  SettingsOfSession,
} from "./shapes/settings.ts";

export {
  Allow,
  AllowForSession,
  Deny,
  Approve,
  KeepPlanning,
  PickedOptions,
  OwnAnswer,
  QuestionAnswer,
  QuestionAnswers,
  PermissionAnswer,
  PlanAnswer,
  RequestAnswer,
} from "./shapes/answers.ts";
export {
  OpenedByMessage,
  OpenedByHarness,
  OpenedByContinuation,
  ChangedTurn,
  ChangedTurns,
} from "./shapes/changed-turns.ts";
export {
  Capability,
  startsWithSlashCommand,
  HarnessDescription,
  HostDescription,
} from "./shapes/harness-description.ts";
export {
  ClientRequestId,
  HostId,
  ProjectId,
  QueuedMessageId,
  SessionId,
  SessionItemId,
  TurnId,
} from "./shapes/ids.ts";
export {
  ImageId,
  isImageId,
  ImageType,
  StoredImage,
  imageLimits,
  imageSignatureLength,
  imageTypeOf,
  imagesPath,
  ImageRefusal,
  ImageRefused,
} from "./shapes/images.ts";
export {
  ItemClosing,
  UserMessage,
  ContinuationMessage,
  AnswerText,
  Thinking,
  ToolCall,
  BackgroundTaskKind,
  BackgroundTask,
  TodoStatus,
  Todo,
  TodoList,
  Compaction,
  AnswerUnconfirmed,
  OtherKind,
  ItemContent,
  ItemSubagent,
  SessionItem,
} from "./shapes/items.ts";
export {
  SessionState,
  RowTurnEnd,
  SessionRow,
  ProjectWithSessions,
  WholeList,
  ProjectAdded,
  ProjectChanged,
  SessionStarted,
  SessionRowChanged,
  SessionGone,
  ListUpdate,
} from "./shapes/list.ts";
export type { ListChange } from "./shapes/list.ts";
export {
  AccessRefused,
  RequestIdUsed,
  FolderRefused,
  SessionNotFound,
  MessageImagesRefusal,
  SendRefusal,
  RefusedFor,
  SendRefused,
  AnswerRefusal,
  AnswerRefused,
  SettingsRefusal,
  SettingsRefused,
  RenameRefusal,
  RenameRefused,
  ProjectNotFound,
} from "./shapes/refusals.ts";
export {
  ChangedLine,
  ChangeHunk,
  FileChange,
  Permission,
  QuestionOption,
  AskedQuestion,
  Question,
  PlanApproval,
  HarnessRequest,
  takesKindOf,
  answeredRequest,
} from "./shapes/requests.ts";
export {
  emptyQueue,
  QueueChangeOutcome,
  QueuedMessage,
  QueueMove,
  SendNowOutcome,
  SessionQueue,
} from "./shapes/queue.ts";
export { Project, Session, WholeSession, SessionChange, SessionUpdate } from "./shapes/sessions.ts";
export {
  PermissionMode,
  modelOption,
  thinkingLevelOption,
  OptionValue,
  HarnessOption,
  OptionPicks,
  SessionSettings,
  HarnessDeclarations,
  SettingsOfSession,
  BenchSettings,
  BenchSettingsChange,
  IdleMinutes,
  IdleTime,
  EnterWhileTurnRuns,
  SettingsChange,
} from "./shapes/settings.ts";
export {
  SlashCommand,
  slashCommandLimits,
  withinSlashCommandLimits,
} from "./shapes/slash-commands.ts";
export { heldBackCommandOf, listedInTheMenu } from "./shapes/held-back.ts";
export {
  SnapshotTaken,
  NoSnapshot,
  SnapshotOutcome,
  TurnSnapshots,
  FileChangeKind,
  LinesChanged,
  ChangedFile,
  TurnChanges,
  FileLines,
  TurnChangeLines,
  ChangesUnavailable,
} from "./shapes/snapshots.ts";
export {
  TurnEndReason,
  HarnessMissing,
  NotSignedIn,
  UsageLimit,
  ConversationGone,
  StopReason,
  HeldBack,
  ModeNotRunnable,
  OptionNotDeclared,
  PlanNotDeclared,
  ImagesNotRead,
  NotSentReason,
  TurnEnd,
  TurnConversation,
  TurnUsage,
  HarnessStarted,
  Turn,
} from "./shapes/turns.ts";

/** The version of the connection: a Client and a Host of different versions refuse each other. */
export const connectionVersion = 49;

/** The path on the Host's port where the connection is opened. */
export const connectionPath = "/connection";

/**
 * The origin of the HTTP requests beside the connection, on the Host's port, for the address the
 * Host gave out, such as `http://127.0.0.1:4100` for `ws://127.0.0.1:4100/connection`.
 */
export const hostHttpOrigin = (connectionUrl: string): string => {
  const address = new URL(connectionUrl);
  return `${address.protocol === "wss:" ? "https:" : "http:"}//${address.host}`;
};

/** The subprotocol that carries the connection's version. */
export const versionProtocol = (version: number): string => `dm-bench.${version}`;

/** The prefix of the subprotocol that carries a Client's access when the connection opens. */
export const accessProtocolPrefix = "dm-bench-access.";

/** The header that carries a Client's access on every request. */
export const accessHeader = "dm-bench-access";

/** The close code with which the Host refuses a Client of another version. */
export const versionMismatchCloseCode = 4001;

/** Checks a Client's access before every method. */
export class Access extends RpcMiddleware.Service<Access>()("dm-bench/core/Access", {
  error: AccessRefused,
  requiredForClient: true,
}) {}

const requestId = ClientRequestId.pipe(Schema.withConstructorDefault(newClientRequestId));

/**
 * What a Client asks of the Host. A Client Request, which changes something, carries an id its
 * Client made: `requestId`, or a message's own. Its Receipt answers the same request again as the
 * first time. `ChangeBenchSettings` alone has no id, and a delete's id is kept until it is done.
 */
export const HostRpcs = RpcGroup.make(
  Rpc.make("DescribeHost", { success: HostDescription }),
  /**
   * The complete list of Projects and Sessions, then every later change of it in the order it
   * was saved. It is not continued from a number: a Client subscribes anew and gets it whole.
   */
  Rpc.make("OpenList", { success: ListUpdate, stream: true }),
  /**
   * The Project for a folder named by its absolute path on the Host machine, made if the
   * folder is no Project yet. A relative path is refused.
   */
  Rpc.make("ProjectForFolder", {
    payload: { requestId, folder: Schema.String },
    success: Project,
    error: Schema.Union([FolderRefused, RequestIdUsed]),
  }),
  Rpc.make("StartSession", {
    payload: { requestId, projectId: ProjectId },
    success: SessionRow,
    error: Schema.Union([ProjectNotFound, RequestIdUsed]),
  }),
  /**
   * The whole Session as saved, then every later saved change in order; it ends with "not
   * found" when the Session is deleted.
   */
  Rpc.make("OpenSession", {
    payload: { sessionId: SessionId },
    success: SessionUpdate,
    error: SessionNotFound,
    stream: true,
  }),
  /**
   * Sends a message to a Session under an id its Client made, with the ids of its images in their
   * order. It starts a Turn, ahead of a held queue, which it releases; or it goes into the running
   * one, or is queued, also without `queue` where the Turn, or an open Harness Request, takes none.
   */
  Rpc.make("SendMessage", {
    payload: {
      sessionId: SessionId,
      itemId: SessionItemId,
      text: Schema.String,
      images: Schema.optionalKey(Schema.Array(Schema.String)),
      /** Whether the user chose to queue it where a Turn runs; without it, he did not. */
      queue: Schema.optionalKey(Schema.Boolean),
    },
    error: SendRefused,
  }),
  /**
   * Sends a Queued Message now. While no Turn runs it starts one, ahead of the others, and releases
   * the queue. A running Turn takes it and goes on; one that starts with a Slash Command, or that the
   * Harness does not take while it works, waits in front instead. A refused one stays queued.
   */
  Rpc.make("SendQueuedNow", {
    payload: { requestId, sessionId: SessionId, messageId: QueuedMessageId },
    success: SendNowOutcome,
    error: Schema.Union([SendRefused, RequestIdUsed]),
  }),
  /**
   * Replaces a Queued Message's text and images, named by their ids in their order; its id, its place
   * and what it was sent with stay. This, a removal and a move leave a held queue held.
   */
  Rpc.make("EditQueuedMessage", {
    payload: {
      requestId,
      sessionId: SessionId,
      messageId: QueuedMessageId,
      text: Schema.String,
      images: Schema.Array(ImageId),
    },
    success: QueueChangeOutcome,
    error: Schema.Union([SendRefused, RequestIdUsed]),
  }),
  Rpc.make("RemoveQueuedMessage", {
    payload: { requestId, sessionId: SessionId, messageId: QueuedMessageId },
    success: QueueChangeOutcome,
    error: Schema.Union([SessionNotFound, RequestIdUsed]),
  }),
  /** Moves a Queued Message past its neighbour; the first one up, or the last one down, stays. */
  Rpc.make("MoveQueuedMessage", {
    payload: { requestId, sessionId: SessionId, messageId: QueuedMessageId, move: QueueMove },
    success: QueueChangeOutcome,
    error: Schema.Union([SessionNotFound, RequestIdUsed]),
  }),
  /** Releases the Session's held queue; one that is not held stays as it is. */
  Rpc.make("ResumeQueue", {
    payload: { requestId, sessionId: SessionId },
    error: Schema.Union([SessionNotFound, RequestIdUsed]),
  }),
  /**
   * Stops the Session's running Turn, which ends as interrupted, and holds the Session's queue, also
   * when no Turn runs, as when it ended just before. It means the Turn that runs as it is first
   * carried out: asked again, it stops no later one.
   */
  Rpc.make("StopTurn", { payload: { requestId, sessionId: SessionId }, error: RequestIdUsed }),
  /**
   * Stops one open Background Task of the Session, named by its Session Item, which closes as
   * interrupted once the Harness has stopped it; the running Turn and the other tasks go on.
   * When the task is not open, or its stop was handed over before, it does nothing.
   */
  Rpc.make("StopBackgroundTask", {
    payload: { requestId, sessionId: SessionId, itemId: SessionItemId },
    error: RequestIdUsed,
  }),
  /**
   * Answers a Harness Request of the Session on which a Turn waits, which closes with the answer. The
   * Harness is handed it once, afterwards; one it did not confirm is told by an `AnswerUnconfirmed`.
   * The answer it was given already succeeds again, under any id, and is not handed over again.
   */
  Rpc.make("AnswerRequest", {
    payload: { requestId, sessionId: SessionId, itemId: SessionItemId, answer: RequestAnswer },
    error: Schema.Union([AnswerRefused, RequestIdUsed]),
  }),
  /**
   * What the Session is set to, with what the Harness Adapter declares, then again whenever
   * either changes; it ends with "not found" when the Session is deleted.
   */
  Rpc.make("OpenSessionSettings", {
    payload: { sessionId: SessionId },
    success: SettingsOfSession,
    error: SessionNotFound,
    stream: true,
  }),
  /**
   * Changes what the Session is set to, from its next Turn on, as `SettingsChange` says, also while
   * a Turn runs, which goes on with what it started with.
   */
  Rpc.make("ChangeSessionSettings", {
    payload: { requestId, sessionId: SessionId, ...SettingsChange.fields },
    error: Schema.Union([SettingsRefused, RequestIdUsed]),
  }),
  /**
   * Gives the Session the title the user set, with its whitespace collapsed and cut at 200
   * characters, also while a Turn runs; no title the Host makes replaces it. The list tells
   * the row.
   */
  Rpc.make("RenameSession", {
    payload: { requestId, sessionId: SessionId, title: Schema.String },
    error: Schema.Union([RenameRefused, RequestIdUsed]),
  }),
  /**
   * Tells the Host that the user sees the Session now, with the newest Turn that ended on its
   * row, or none. The Host keeps it as when the Session was last seen, by its own clock, unless
   * a newer Turn has ended meanwhile.
   */
  Rpc.make("TellSessionSeen", {
    payload: { requestId, sessionId: SessionId, endedTurn: Schema.NullOr(TurnId) },
    error: Schema.Union([SessionNotFound, RequestIdUsed]),
  }),
  /**
   * Tells the Host that the user opened the menu of Slash Commands in the Session. It is answered at
   * once; where the Host then asks the Harness for them again, `OpenSessionSettings` tells a list
   * that differs. It is no Client Request: it changes nothing of the user's and saves nothing.
   */
  Rpc.make("TellSlashMenuOpened", { payload: { sessionId: SessionId } }),
  /**
   * DM Bench's own settings, then again after every change of them, to every Client that
   * subscribed.
   */
  Rpc.make("OpenBenchSettings", { success: BenchSettings, stream: true }),
  /**
   * Changes DM Bench's own settings; what is not named stays. A value a setting already has
   * changes nothing and tells nothing. It keeps no Receipt: asking it twice does no harm.
   */
  Rpc.make("ChangeBenchSettings", { payload: BenchSettingsChange.fields }),
  /**
   * Switches Project Trust on or off for one Project, and the list tells every Client the Project
   * as changed. Switching off removes nothing already recorded. A value the Project already has
   * changes nothing and tells nothing.
   */
  Rpc.make("ChangeProjectTrust", {
    payload: { requestId, projectId: ProjectId, projectTrust: Schema.Boolean },
    error: Schema.Union([ProjectNotFound, RequestIdUsed]),
  }),
  /**
   * Deletes the Session for good once what its Harness Adapter ran is stopped, its stored files and
   * Snapshots after the answer; nothing of the Harness's own files or the Project's folder. A Session
   * the Host does not have, also one deleted before, is no error.
   */
  Rpc.make("DeleteSession", { payload: { requestId, sessionId: SessionId }, error: RequestIdUsed }),
  /**
   * The Session's Turns that changed files, complete at subscribe and again, as it then stands,
   * after saved changes that change it; a Client that falls behind gets the newest list, not
   * each one between. It ends with "not found" when the Session is deleted.
   */
  Rpc.make("OpenChangedTurns", {
    payload: { sessionId: SessionId },
    success: ChangedTurns,
    error: SessionNotFound,
    stream: true,
  }),
  /**
   * The list of a Turn's changes with each file's lines, both worked out from its two Snapshots when
   * asked: a binary file has none, a file's are cut at 2,000 lines or 100,000 characters, and past
   * 5 MB in all the rest come without; with the Snapshots gone the changes are unavailable.
   */
  Rpc.make("ChangesOfTurn", {
    payload: { sessionId: SessionId, turnId: TurnId },
    success: TurnChangeLines,
    error: Schema.Union([SessionNotFound, ChangesUnavailable]),
  }),
).middleware(Access);

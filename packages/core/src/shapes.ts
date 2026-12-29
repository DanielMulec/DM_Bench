import { Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";
import { ChangedTurns } from "./shapes/changed-turns.ts";
import { HostDescription } from "./shapes/harness-description.ts";
import { ProjectId, SessionId, SessionItemId, TurnId } from "./shapes/ids.ts";
import { ListUpdate, SessionRow } from "./shapes/list.ts";
import {
  AccessRefused,
  AnswerRefused,
  FolderRefused,
  ProjectNotFound,
  RenameRefused,
  SendRefused,
  SessionNotFound,
  SettingsRefused,
} from "./shapes/refusals.ts";
import { RequestAnswer } from "./shapes/answers.ts";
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
  ChangedTurn,
  ChangedTurns,
} from "./shapes/changed-turns.ts";
export {
  Capability,
  startsWithSlashCommand,
  HarnessDescription,
  HostDescription,
} from "./shapes/harness-description.ts";
export { HostId, ProjectId, SessionId, SessionItemId, TurnId } from "./shapes/ids.ts";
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
  AnswerText,
  Thinking,
  ToolCall,
  BackgroundTaskKind,
  BackgroundTask,
  TodoStatus,
  Todo,
  TodoList,
  Compaction,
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
  FolderRefused,
  SessionNotFound,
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
} from "./shapes/requests.ts";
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
  TurnEnd,
  TurnConversation,
  TurnUsage,
  HarnessStarted,
  Turn,
} from "./shapes/turns.ts";

/** The version of the connection: a Client and a Host of different versions refuse each other. */
export const connectionVersion = 37;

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
    payload: { folder: Schema.String },
    success: Project,
    error: FolderRefused,
  }),
  Rpc.make("StartSession", {
    payload: { projectId: ProjectId },
    success: SessionRow,
    error: ProjectNotFound,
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
   * Sends a message to a Session under an id its Client made, with the images the Host stored
   * for it, by their ids in the order attached. It starts a Turn with the message, or hands it
   * to the Turn that runs, where the Harness takes a message while a Turn runs.
   */
  Rpc.make("SendMessage", {
    payload: {
      sessionId: SessionId,
      itemId: SessionItemId,
      text: Schema.String,
      images: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    error: SendRefused,
  }),
  /**
   * Stops the Session's running Turn, which ends as interrupted, and leaves its Background Tasks
   * running; when no Turn runs, it does nothing.
   */
  Rpc.make("StopTurn", { payload: { sessionId: SessionId } }),
  /**
   * Stops one open Background Task of the Session, named by its Session Item, which closes as
   * interrupted once the Harness has stopped it; the running Turn and the other tasks go on.
   * When the task is not open, or its stop was handed over before, it does nothing.
   */
  Rpc.make("StopBackgroundTask", { payload: { sessionId: SessionId, itemId: SessionItemId } }),
  /**
   * Stops every open Background Task of the Session, handing the Harness one stop for each, one
   * after another; the running Turn goes on. When none is open, it does nothing.
   */
  Rpc.make("StopAllBackgroundTasks", { payload: { sessionId: SessionId } }),
  /** Answers a Harness Request of the Session, which the Turn that waits on it takes. */
  Rpc.make("AnswerRequest", {
    payload: { sessionId: SessionId, itemId: SessionItemId, answer: RequestAnswer },
    error: AnswerRefused,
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
    payload: { sessionId: SessionId, ...SettingsChange.fields },
    error: SettingsRefused,
  }),
  /**
   * Gives the Session the title the user set, with its whitespace collapsed and cut at 200
   * characters, also while a Turn runs; no title the Host makes replaces it. The list tells
   * the row. No Receipt is kept.
   */
  Rpc.make("RenameSession", {
    payload: { sessionId: SessionId, title: Schema.String },
    error: RenameRefused,
  }),
  /**
   * Tells the Host that the user sees the Session now, with the newest Turn that ended on its
   * row, or none. The Host keeps it as when the Session was last seen, by its own clock, unless
   * a newer Turn has ended meanwhile. It keeps no Receipt: telling it twice does no harm.
   */
  Rpc.make("TellSessionSeen", {
    payload: { sessionId: SessionId, endedTurn: Schema.NullOr(TurnId) },
    error: SessionNotFound,
  }),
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
   * changes nothing and tells nothing. No Receipt is kept.
   */
  Rpc.make("ChangeProjectTrust", {
    payload: { projectId: ProjectId, projectTrust: Schema.Boolean },
    error: ProjectNotFound,
  }),
  /**
   * Deletes the Session from DM Bench for good, once its running Turn and what its Harness
   * Adapter ran are stopped; nothing of the Harness's own files or the Project's folder. A
   * Session the Host does not have, also one deleted before, is no error. No Receipt is kept.
   */
  Rpc.make("DeleteSession", { payload: { sessionId: SessionId } }),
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
   * The list of a Turn's changes with each file's lines, worked out from its two Snapshots when
   * asked: a binary file has none, a file's are cut at 2,000 lines or 100,000 characters, and past
   * 5 MB in all the rest come without; with the Snapshots gone the changes are unavailable.
   */
  Rpc.make("ChangesOfTurn", {
    payload: { sessionId: SessionId, turnId: TurnId },
    success: TurnChangeLines,
    error: Schema.Union([SessionNotFound, ChangesUnavailable]),
  }),
).middleware(Access);

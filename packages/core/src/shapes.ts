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
 * full, version 20 the change a permission's tool call will make to a file, line by line,
 * version 21 a Turn's Snapshots, or why it lacks them, and the list of its changes, version 22
 * the lines of a Turn's changes, version 23 the Background Task, the Capability for it, and a
 * Turn the Harness started by itself with the Background Task that opened it, version 24 the
 * todo list as a kind of Session Item, version 25 a first Snapshot that timed out, and one the
 * Host did not try, as why a Turn lacks one, version 26 stopping one Background Task and all of
 * a Session's, when a Background Task started, and the refusal of a change of the Harness
 * Options while one is open, version 27 the Session's Turns that changed files, as a
 * subscription of its own, and the list of a Turn's changes with their lines, version 28 the
 * Background Task's kinds subagent, workflow run and watch, version 29 the Slash Commands the
 * Harness Adapter declares in a Session's Working Folder, version 30 the images of a message:
 * storing an image and reading one over HTTP on the same port, the images a message names and
 * a user's message holds, the Capability for them, and the refusals of a message for them, version 31 the compaction as a kind of Session Item and
 * the refusal of a message that starts with a command DM Bench holds back, version 32 the
 * images of a message sent into a running Turn, and the refusals of a message for an image
 * whose bytes are no longer of the type it was stored as or pass 10 MiB.
 */
export const connectionVersion = 32;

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
   * for it, by their ids in the order attached, none when not named; an id that names no image
   * the Host stored is refused with the message. It starts a Turn with the message, or hands
   * it to the Turn that runs, where the Harness takes a message while a Turn runs.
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
  /** Changes what the Session is set to, from its next Turn on, as `SettingsChange` says. */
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
   * Tells the Host that the user sees the Session now, as the Client shows it: with the newest
   * Turn that ended on its row, or none. The Host keeps it as when the Session was last seen,
   * by its own clock, unless a newer Turn has ended meanwhile, which the user has not seen. It
   * keeps no Receipt: telling it twice does no harm.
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
   * Deletes the Session from DM Bench for good, once its running Turn is stopped and its
   * Harness Adapter has stopped what it ran. It removes nothing from the Harness's own files
   * and nothing from the Project's folder. A Session the Host does not have, also one deleted
   * before, is no error: nothing is done. No Receipt is kept.
   */
  Rpc.make("DeleteSession", { payload: { sessionId: SessionId } }),
  /**
   * The Session's Turns that changed files, each with its number, what started it and its
   * totals, and whether its newest Turn lacked a Snapshot because the folder is no Git
   * repository: complete at subscribe, and complete again, as it then stands, after saved
   * changes that change it; a Client that falls behind gets the newest list, not each one
   * between. It ends with "not found" when the Session is deleted.
   */
  Rpc.make("OpenChangedTurns", {
    payload: { sessionId: SessionId },
    success: ChangedTurns,
    error: SessionNotFound,
    stream: true,
  }),
  /**
   * The list of a Turn's changes as saved, with the lines of each file it holds, worked out
   * from the Turn's two Snapshots each time it is asked. A file's lines are cut at 2,000 lines or 100,000
   * characters; past 5 MB for the whole answer, the files after come without lines; a binary
   * file comes without them. It answers that the changes are no longer available once the
   * Turn's Snapshots are gone from the repository.
   */
  Rpc.make("ChangesOfTurn", {
    payload: { sessionId: SessionId, turnId: TurnId },
    success: TurnChangeLines,
    error: Schema.Union([SessionNotFound, ChangesUnavailable]),
  }),
).middleware(Access);

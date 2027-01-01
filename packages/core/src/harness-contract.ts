/**
 * The Harness Contract: what every Harness Adapter offers to the rest of DM Bench, whichever
 * Harness it drives (ADR 0003).
 */
import type { Effect, Stream } from "effect";

import type {
  Capability,
  HarnessOption,
  ImageType,
  ItemClosing,
  ItemContent,
  OptionPicks,
  PermissionMode,
  RequestAnswer,
  SessionItemId,
  SlashCommand,
  StopReason,
  Todo,
  TurnEndReason,
  TurnUsage,
} from "./shapes.ts";

/** A Harness Conversation that a Turn resumes, as the Harness named it. */
export interface ResumedConversation {
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
  /** A position the Harness reported, to resume at, or null for its end, as at every start of the Host's. */
  readonly resumeAt: string | null;
}

/** An image of the user's message, with its type, as the Host told it from its bytes. */
export interface MessageImage {
  readonly type: ImageType;
  readonly bytes: Uint8Array;
}

export interface TurnMessage {
  /** The id of its Session Item, which its Client made. */
  readonly id: SessionItemId;
  /** Empty for a message of images alone. */
  readonly text: string;
  /**
   * In the order attached, none without the Capability for images; the Harness is handed them as
   * they are, before the text.
   */
  readonly images: ReadonlyArray<MessageImage>;
}

/**
 * What a Turn starts with: a message, handed to the Harness in a Working Folder, on a new
 * Harness Conversation or on one it resumes.
 */
export interface TurnStart {
  readonly workingFolder: string;
  readonly message: TurnMessage;
  /** The Harness Conversation to resume, or null to start a new one. */
  readonly resume: ResumedConversation | null;
  /**
   * The Session's title as the Turn starts, or null while it has none. A Harness Conversation
   * that the Turn starts takes it as its name, so that the Harness makes none of its own; a
   * Turn that resumes one leaves its name as it is.
   */
  readonly title: string | null;
  /**
   * The Session's Permission Mode. The Host takes a change of it only to a mode the Harness
   * Adapter declares; a new Session is on Full access.
   */
  readonly permissionMode: PermissionMode;
  /**
   * Whether Plan is on in the Session; the Host turns it on only where the Harness Adapter
   * declares Plan.
   */
  readonly plan: boolean;
  /**
   * The Session's picks of the Harness Options; an option without a pick is on Default, for
   * which the Harness is handed nothing. Once the Harness Adapter has said what the Harness has,
   * the Host hands only picks it declares; until then, the Session's saved picks as they are.
   */
  readonly picks: OptionPicks;
  /**
   * The newest todo list reported for the main agent on this Harness Conversation, empty while
   * none was. A Harness can report a change to one todo without the rest, also after a restart;
   * the Harness Adapter reports the whole list after each change, as a `TodoList` Session Item.
   */
  readonly todoList: ReadonlyArray<Todo>;
}

/** The Harness Options a Harness Adapter declares for a Session's picks. */
export interface DeclaredOptions {
  /** The Harness Options, in the Harness's order. */
  readonly options: ReadonlyArray<HarnessOption>;
  /** The Permission Modes the Harness does not report it can run with these picks. */
  readonly unsupportedModes: ReadonlyArray<PermissionMode>;
}

/**
 * What a Harness said of itself in a Working Folder, as its Harness Adapter read it: for any
 * picks, the Harness Options it declares with them, as the Model picked decides the thinking
 * levels; and the Slash Commands it takes there, in its order, cut to `slashCommandLimits`.
 */
export interface HarnessAnswer {
  readonly declare: (picks: OptionPicks) => DeclaredOptions;
  readonly slashCommands: ReadonlyArray<SlashCommand>;
}

/**
 * The user stopped the Turn, or the Host's stop stops it: the Harness ends it as interrupted, keeping
 * in its conversation that its work was stopped. On the user's stop DM Bench ends the stream, held or
 * not, and closes its Background Tasks as interrupted; the Host's next start closes them as cancelled.
 */
interface StopTurn {
  readonly _tag: "StopTurn";
}

/**
 * The user answered an open Harness Request with an answer it offers: of the running Turn, or of a
 * Background Task's subagent; none after the user's stop. An approved plan goes on in
 * `permissionMode` out of plan mode (`PermissionModeTaken`); the request is reported closed.
 */
interface AnswerRequest {
  readonly _tag: "AnswerRequest";
  readonly request: SessionItemId;
  readonly answer: RequestAnswer;
  /**
   * The Session's Permission Mode as the answer is given, which may be another than the one the
   * Turn started in.
   */
  readonly permissionMode: PermissionMode;
}

/**
 * One Turn of a stream, told from every other on it: one the user started by the message it started
 * with, one the Harness started by the id its Harness Adapter gave it (`TurnStarted`).
 */
export type TurnIdentity =
  | { readonly _tag: "User"; readonly message: SessionItemId }
  | { readonly _tag: "Harness"; readonly turn: string };

/**
 * A further message while the Turn runs, saved open as a Session Item of the Turn, handed over
 * once and only with the Capability. The Harness Adapter hands it on with no priority of its own,
 * also just after the Harness reported its end, and reports it taken once the Harness took it.
 */
interface SendMessage {
  readonly _tag: "SendMessage";
  /** A Turn that failed or was interrupted meanwhile takes it no more, whatever runs by then. */
  readonly intoTurn: TurnIdentity;
  readonly message: TurnMessage;
}

/**
 * The user sent a message while no Turn runs on the stream, which said it takes the Turn. The
 * Harness starts it on the Harness Conversation, set first to the Session's settings as they are
 * now, its picks among them, and reports the message taken once it took it.
 */
interface StartTurn extends Pick<
  TurnStart,
  "message" | "title" | "permissionMode" | "plan" | "picks" | "todoList"
> {
  readonly _tag: "StartTurn";
}

/**
 * The user stopped one open Background Task of the stream, whether or not a Turn runs. The Harness
 * stops that task alone and reports it closed as interrupted once it has stopped. DM Bench hands
 * it over only with the Capability for background tasks, and once for each task.
 */
interface StopTask {
  readonly _tag: "StopTask";
  readonly task: SessionItemId;
}

/**
 * The Session's title as the name of the stream's Harness Conversation, also while a Turn runs, for
 * a Harness Adapter that `namesOnStream`. It writes it through what it runs and answers `NameAnswer`.
 */
interface NameConversation {
  readonly _tag: "NameConversation";
  /** DM Bench's number of this hand-over on the stream, which its answer names. */
  readonly attempt: number;
  readonly name: string;
  /**
   * When DM Bench gives the name up, in milliseconds on Effect's clock: the Harness Adapter hands
   * it to the Harness only before then.
   */
  readonly until: number;
}

/**
 * What the stream a Turn's start opens takes from DM Bench, in the order DM Bench hands it
 * over. The stream goes on after its Turn's end: it ends when DM Bench ends it, or when the Harness
 * Adapter ends it by itself while no Turn runs on it, as when the Harness stopped.
 */
export type StreamInput =
  | SendMessage
  | StopTurn
  | AnswerRequest
  | StartTurn
  | StopTask
  | NameConversation;

/**
 * A Harness Adapter that stops taking them before its stream has ended takes them uninterruptibly:
 * only the wait for the next one is then interrupted, and none is lost on its way, as a `StartTurn`
 * would be that DM Bench holds for handed over and the adapter never saw (ADR 0025).
 */
type StreamInputs = Stream.Stream<StreamInput>;

/**
 * The position the Harness Conversation has settled at, which the Host keeps: a Turn could go on
 * from it without being refused or redoing what a cut Turn left unanswered. A later Turn resumes the
 * conversation named here; another than the one resumed is a new one.
 */
interface ResumePositionMoved {
  readonly _tag: "ResumePositionMoved";
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
  readonly position: string;
}

/**
 * The Harness began a new Harness Conversation, told once, before its first message is reported taken,
 * so that a later Turn can resume it at its end though this one is cut before a position settled.
 */
interface ConversationBegan {
  readonly _tag: "ConversationBegan";
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
}

/**
 * The Harness took a message of the user's in the Turn, the one it started with or one sent
 * into it, which it names by the raw id it gives.
 */
interface MessageTaken {
  readonly _tag: "MessageTaken";
  readonly id: SessionItemId;
  readonly rawId: string | null;
}

/**
 * The subagent that made a Session Item and that subagent's parent. A subagent is named by
 * the id of the Session Item that started it, the tool call of its parent; the parent is the
 * subagent that made that tool call, or null when the Harness's main agent did.
 */
export interface SubagentOfItem {
  readonly id: SessionItemId;
  readonly parent: SessionItemId | null;
}

/**
 * A Session Item as the Harness reports it now: opened, changed or closed. A later report
 * under the same id is the same Session Item (ADR 0023).
 */
export interface ItemReported {
  readonly _tag: "ItemReported";
  /** The id the Harness Adapter computed for it. */
  readonly id: SessionItemId;
  readonly rawId: string | null;
  /**
   * The subagent that made it, or null when the Harness's main agent did. A Background Task a subagent
   * started is saved in the Turn of that subagent's own task, and its end closes it, not the subagent's.
   */
  readonly subagent: SubagentOfItem | null;
  readonly content: ItemContent;
  /** How it closed, or null while it is open. */
  readonly closing: ItemClosing | null;
}

/**
 * The Harness's main agent ended its work; a subagent's end does not count. It ends the Turn,
 * unless it completed while a message sent into the Turn is still untaken: the Harness then takes
 * that message next and reports another end, whose usage counts from this one, or never read it.
 */
interface TurnEnded {
  readonly _tag: "TurnEnded";
  readonly reason: TurnEndReason;
  /**
   * The Harness's own words on why, when it gave any; never the Harness Adapter's own, which
   * go to the log.
   */
  readonly message: string | null;
  /** What stopped a Turn that failed, when the Harness Adapter knows it. */
  readonly stopReason: StopReason | null;
  /** The usage totals the Harness reported for the Turn, when it reported any. */
  readonly usage: TurnUsage | null;
}

/**
 * The Harness said at the Turn's start what it can be set to and which Slash Commands it takes
 * in the Turn's Working Folder. It replaces what the Host kept for that folder, so that what the
 * Harness offers after a sign-in shows without a restart of the Host.
 */
interface HarnessAnswered {
  readonly _tag: "HarnessAnswered";
  readonly answer: HarnessAnswer;
}

/**
 * The Slash Commands the Harness takes in the Working Folder of the stream changed, as when a
 * file of a command was added there: all of them, in its order, cut to `slashCommandLimits`.
 * They replace the ones the Host kept for that folder, whether or not a Turn runs.
 */
interface SlashCommandsChanged {
  readonly _tag: "SlashCommandsChanged";
  readonly slashCommands: ReadonlyArray<SlashCommand>;
}

/**
 * Whether work runs on the stream that its end would kill, as a Background Task. A stream is not
 * held until its Harness Adapter says so. DM Bench never ends a held stream for being idle; a
 * stream whose Turn the user stopped ends with that Turn, held or not.
 */
interface StreamHeld {
  readonly _tag: "StreamHeld";
  readonly held: boolean;
}

/**
 * The Harness started a Turn by itself while no Turn runs on the stream, as when a Background
 * Task's end or notice set it to work: that task, or null when the Harness did not tell which.
 * DM Bench takes it only with the Capability for background tasks; else it passes it over.
 */
interface TurnStarted {
  readonly _tag: "TurnStarted";
  /** The Harness Adapter's own id of the Turn, given to no other Turn on the stream. */
  readonly turn: string;
  readonly task: SessionItemId | null;
}

/**
 * The Harness told, while a Turn it started by itself runs, which Background Task's end or
 * notice opened it, as when it did not tell at the Turn's start. DM Bench takes it only for a
 * Turn the Harness started by itself, which names that task from then on.
 */
interface TurnOpenedBy {
  readonly _tag: "TurnOpenedBy";
  readonly task: SessionItemId;
}

/**
 * The Harness named its conversation, in its words, as the user's rename Slash Command told it.
 * DM Bench takes it as the Session's title set by the user and as the name last written into that
 * Harness Conversation. It is reported only for a rename Slash Command the user sent.
 */
interface ConversationNamed {
  readonly _tag: "ConversationNamed";
  readonly name: string;
}

/**
 * The Harness provably never read a message (ADR 0025): its stream ends first, or the Harness dropped
 * it unstarted, or its Harness Adapter took it back; one with no report may have been read. It is
 * reported before an end of the message's Turn wherever it is known by then, else also after it.
 */
interface MessageNeverRead {
  readonly _tag: "MessageNeverRead";
  readonly id: SessionItemId;
  /**
   * Whether the stream ends with it. Once it has, DM Bench hands a message that starts a Turn to a
   * new one, once, with those sent into the Turn never read either; a failed end without a stop
   * reason reported between does not count. One sent into a Turn that ended starts a later one.
   */
  readonly streamEnds: boolean;
}

/**
 * The Harness runs on in this Permission Mode, which it took for the approved plan of `request`
 * (`AnswerRequest`). For a change to another Permission Mode it did not take, nothing is reported,
 * and DM Bench holds the mode unknown.
 */
interface PermissionModeTaken {
  readonly _tag: "PermissionModeTaken";
  readonly request: SessionItemId;
  readonly permissionMode: PermissionMode;
}

/** What a Session is set to, as the next Turn on a stream would run with it. */
export type TurnSettings = Pick<TurnStart, "permissionMode" | "plan" | "picks">;

/**
 * The Harness Adapter could not say whether its stream takes the next Turn. The words are for the
 * log, the Harness Adapter's own.
 */
export interface TakingNotAnswered {
  readonly _tag: "TakingNotAnswered";
  readonly message: string;
}

/** What a Harness reports of a Turn that runs on the stream. */
export type TurnReport =
  | ConversationBegan
  | ResumePositionMoved
  | MessageTaken
  | ItemReported
  | TurnOpenedBy
  | TurnEnded;

/** What a Harness reports of itself in the Working Folder of the stream. */
export type DeclarationReport = HarnessAnswered | SlashCommandsChanged;

/** The Harness wrote the name of a `NameConversation` into the Harness Conversation it runs. */
interface NameWritten {
  readonly _tag: "NameWritten";
  readonly attempt: number;
  /** The Harness's own id of the conversation it named. */
  readonly conversationId: string;
}

/**
 * The Harness did not write the name of a `NameConversation`. The words are for the log, the
 * Harness's own where it gave any, else its Harness Adapter's.
 */
interface NameRefused {
  readonly _tag: "NameRefused";
  readonly attempt: number;
  readonly message: string;
}

/** How the Harness answered a `NameConversation`. */
export type NameAnswer = NameWritten | NameRefused;

/**
 * What a Harness reports along the stream a Turn's start opens. A Background Task is reported while
 * open or as it closes; it and its subagent's reports (by `toolCall`) belong to the Turn it was
 * first reported in, also after its end. The stream's end, not the Host's stop, cancels it.
 */
export type HarnessReport =
  | TurnReport
  | DeclarationReport
  | StreamHeld
  | TurnStarted
  | ConversationNamed
  | MessageNeverRead
  | PermissionModeTaken
  | NameAnswer;

/** The stream a Turn's start opens on a Harness Adapter. */
export interface HarnessStream {
  readonly reports: Stream.Stream<HarnessReport>;
  /**
   * Whether the stream takes the next Turn, set as the Session is now, asked at a message while no
   * Turn runs; DM Bench compares no settings itself. It may look at the world, not wait on its own
   * reports; DM Bench gives it a limited time, and a stream that gave no answer takes no Turn.
   */
  readonly takesTurn: (next: TurnSettings) => Effect.Effect<boolean, TakingNotAnswered>;
}

/**
 * What a title call is handed: DM Bench's own instruction, the same for every Harness, and the
 * Session's first message, which the title is to name.
 */
export interface TitleAsked {
  readonly instruction: string;
  readonly message: string;
}

/**
 * The Harness made no title. The words are for the log, the Harness's own where it gave any,
 * else its Harness Adapter's.
 */
export interface TitleNotMade {
  readonly _tag: "TitleNotMade";
  readonly message: string;
}

export interface ConversationNaming {
  /** The Harness's own id of the conversation, as it reported it. */
  readonly conversationId: string;
  /** The folder the conversation's Turns worked in. */
  readonly workingFolder: string;
  /** The name the conversation is to have, the Session's title. */
  readonly name: string;
}

/**
 * The Harness Conversation was not named. The words are for the log, the Harness's own where
 * it gave any, else its Harness Adapter's.
 */
export interface ConversationNotNamed {
  readonly _tag: "ConversationNotNamed";
  readonly message: string;
}

/** The words are for the log, the Harness Adapter's own. */
export interface TrustNotRecorded {
  readonly _tag: "TrustNotRecorded";
  readonly message: string;
}

/** How many captures of the user's login shell the Host had begun when the mark was taken. */
export interface EnvironmentMark {
  readonly capturesBegun: number;
}

/** The environment a process of a Harness is started with, whole. */
export type StartEnvironment = Readonly<Record<string, string>>;

/** The names a Harness Adapter keeps from its Harness. */
export interface EnvironmentNames {
  /** Left out wherever they come from: the marks a running Harness leaves on what it starts. */
  readonly leftOut: ReadonlyArray<string>;
  /** Left out of what the login shell exports; the Host's own value reaches the Harness. */
  readonly neverFromTheShell: ReadonlyArray<string>;
}

/** What the Host hands a Harness Adapter as the adapter fills its Slot. */
export interface AdapterHost {
  /**
   * The environment to start a process of the Harness with, asked anew at each start: the Host's
   * own, with what the user's login shell exports over it while the user's setting says so. Its
   * values are the user's, secrets among them, and go nowhere but to the Harness.
   */
  readonly startEnvironment: (names: EnvironmentNames) => Effect.Effect<StartEnvironment>;
  /** Read before the `startEnvironment` on whose `PATH` the adapter looks for its program. */
  readonly environmentMark: () => EnvironmentMark;
  /**
   * For a program that a lookup after `since` did not find: ends once a capture of the login
   * shell begun after `since` is what `startEnvironment` gives, starting one when none was begun;
   * at once on a Host that asks no shell.
   */
  readonly refreshEnvironment: (since: EnvironmentMark) => Effect.Effect<void>;
}

export interface HarnessAdapter {
  /** The Harness's name, as the interface shows it. */
  readonly name: string;
  /**
   * What the Harness can do. Without `messageWhileTurnRuns` the Host queues a message sent
   * while a Turn runs; without `backgroundTasks` it passes over the Background Tasks and the
   * Turns the Harness starts by itself, and hands it no stop of one task.
   */
  readonly capabilities: ReadonlyArray<Capability>;
  /** The command that installs the Harness, which the interface shows when it is missing. */
  readonly installCommand: string;
  /** The command that signs the Harness in, which the interface shows when it is not. */
  readonly signInCommand: string;
  /**
   * The name of the Harness's setting that decides how long it keeps its conversations, which
   * the interface names when a Harness Conversation is gone.
   */
  readonly conversationRetentionSetting: string;
  /** The Permission Modes the Harness has, in the order the interface offers them. */
  readonly permissionModes: ReadonlyArray<PermissionMode>;
  /** Whether the Harness has Plan, under which it plans first and changes nothing. */
  readonly plan: boolean;
  /**
   * Asks the Harness, in a Working Folder, what it can be set to and which Slash Commands it
   * takes there, without a message, so that it costs no usage; null when it cannot say within a
   * limited time. Interrupting it ends what it started within a limited time.
   */
  readonly askDeclarations: (workingFolder: string) => Effect.Effect<HarnessAnswer | null>;
  /**
   * Starts a Turn and opens the stream of what the Harness reports, open after it (`StreamInput`).
   * Ending the stream stops all the Harness Adapter runs for it within a limited time; a stop ends
   * the running Turn as interrupted within a limited time, also before the Harness has started.
   */
  readonly runTurn: (start: TurnStart, inputs: StreamInputs) => HarnessStream;
  /**
   * Makes a title for a Session's first message; without it the Session keeps that message, cut
   * short. It runs beside the Turn, never sees its answer, keeps nothing such as a Harness
   * Conversation, and once interrupted ends what it started within a limited time.
   */
  readonly makeTitle?: (asked: TitleAsked) => Effect.Effect<string, TitleNotMade>;
  /**
   * Writes a name into an existing Harness Conversation, where the Harness lists its conversations.
   * DM Bench calls it only while the Session has no open stream, which would hold the conversation.
   */
  readonly nameConversation?: (
    naming: ConversationNaming,
  ) => Effect.Effect<void, ConversationNotNamed>;
  /**
   * Whether an open stream takes the Session's title as its Harness Conversation's name
   * (`NameConversation`); without it DM Bench names one only through `nameConversation`.
   */
  readonly namesOnStream?: boolean;
  /**
   * Records a Working Folder as trusted in the Harness's own files, so that the folder's own
   * settings count as in the terminal; without it DM Bench records nothing for the Harness.
   * Interrupting it ends what it started within a limited time.
   */
  readonly recordTrust?: (workingFolder: string) => Effect.Effect<void, TrustNotRecorded>;
}

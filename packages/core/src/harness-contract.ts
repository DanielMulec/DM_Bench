/**
 * The Harness Contract: what every Harness Adapter offers to the rest of DM Bench, whichever
 * Harness it drives (ADR 0003). It holds what the paths built so far use; each later spec
 * adds what it uses.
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
  /** The position to resume at, as the Harness last reported it, or null for its end. */
  readonly resumeAt: string | null;
}

/** An image of the user's message, with its type, as the Host told it from its bytes. */
export interface MessageImage {
  readonly type: ImageType;
  readonly bytes: Uint8Array;
}

/**
 * The user's message that starts a Turn, under the id of the Session Item its Client made: its
 * text, empty for a message of images alone, and its images in the order they were attached,
 * none where the Harness Adapter does not declare the Capability for images. The Harness is
 * handed the images as they are, before the text.
 */
export interface TurnMessage {
  readonly id: SessionItemId;
  readonly text: string;
  readonly images: ReadonlyArray<MessageImage>;
}

/**
 * What a Turn starts with: a message, handed to the Harness in a Working Folder, on a new
 * Harness Conversation or on one it resumes.
 */
export interface TurnStart {
  /** The folder the Harness works in. */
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
  /** Whether Plan is on in the Session; the Host turns it on only where the Harness Adapter declares Plan. */
  readonly plan: boolean;
  /**
   * The Session's picks of the Harness Options, by option; an option without a pick is on
   * Default, for which the Harness is handed nothing. While the Harness Adapter has said what
   * the Harness has, the Host hands only picks it declares, and the Session's saved picks as
   * they are while it has not.
   */
  readonly picks: OptionPicks;
  /**
   * The Session's todo list on the Harness Conversation the Turn runs on: the newest the Harness
   * Adapter reported for the main agent in a Turn on it, empty while it reported none, as on a
   * new conversation. A Harness can report a change to one todo, named by the id its Harness
   * Adapter gave it, without the rest, also in a process started after a restart: the Harness
   * Adapter reports the whole list after each change of it as a `TodoList` Session Item, and a
   * todo the Harness reports as deleted leaves it.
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
 * The user stopped the Turn that runs on the stream, or the Host's stop stops it. The Harness
 * ends it as interrupted and keeps in its Harness Conversation that its work was stopped; what
 * the Turn did so far stays, and so do the Background Tasks it started.
 */
interface StopTurn {
  readonly _tag: "StopTurn";
}

/**
 * The user answered a Harness Request of the Turn that runs on the stream, or one a Background
 * Task's subagent opened, whether or not a Turn runs, which is open and offers that answer. The
 * Harness goes on as the answer says, an approved plan in the Turn's Permission Mode and out of
 * its plan mode, and reports the request closed with the answer in it. The user's stop of the
 * Turn leaves a request of a Background Task's subagent open to its answer.
 */
interface AnswerRequest {
  readonly _tag: "AnswerRequest";
  /** The Session Item of the request. */
  readonly request: SessionItemId;
  readonly answer: RequestAnswer;
}

/**
 * The user sent a further message while the Turn runs, which DM Bench saved open as a Session
 * Item of the Turn under the id its Client made, with its text and its images as a Turn's message
 * has them. The Harness Adapter hands it to the Harness under that id, its images before its
 * text as for a Turn's message, with no priority of its own, also when the Harness has just reported the end
 * of its work, as the Harness takes it next; it reports the message taken once the Harness
 * took it. DM Bench hands it over only where the Harness Adapter declares the Capability, and
 * never a second time.
 */
interface SendMessage {
  readonly _tag: "SendMessage";
  readonly message: TurnMessage;
}

/**
 * The user sent a message while no Turn runs on the stream, which the Harness Adapter holds
 * open after the end of the Turn before (`StreamHeld`); DM Bench saved it as the message of
 * the next Turn, under the id its Client made. The Harness starts that Turn on the stream, in
 * the same Harness Conversation and with the same picks of the Harness Options as the Turn
 * that opened the stream, and with the Session's title, Permission Mode, Plan and todo list as
 * they are now, set on the Harness before it is handed the message; it reports the message
 * taken once it took it, and the Turn's end as for any Turn.
 */
interface StartTurn extends Pick<
  TurnStart,
  "message" | "title" | "permissionMode" | "plan" | "todoList"
> {
  readonly _tag: "StartTurn";
}

/**
 * The user stopped one open Background Task of the stream, by the id of its Session Item,
 * whether or not a Turn runs. The Harness stops that task alone, and leaves the Turn and the
 * other tasks running; it reports the task closed as interrupted once it has stopped. DM Bench
 * hands it over only where the Harness Adapter declares the Capability for background tasks,
 * and once for each task.
 */
interface StopTask {
  readonly _tag: "StopTask";
  readonly task: SessionItemId;
}

/**
 * What the stream a Turn's start opens takes from DM Bench, in the order DM Bench hands it
 * over. A Turn that runs on it takes three inputs: a further message, the answer to a Harness
 * Request, and a stop, which stops the Turn alone and leaves its Background Tasks running.
 * While no Turn runs on it, it takes the start of the next Turn. Whether or not a Turn runs, it
 * takes the stop of one Background Task.
 */
export type StreamInput = SendMessage | StopTurn | AnswerRequest | StartTurn | StopTask;

/**
 * The Harness Conversation the Turn runs on moved on: a later Turn resumes it at this
 * position. The position is the Harness's own; no code outside its Harness Adapter reads it. A
 * Harness Adapter reports only a position the Harness has settled, from which a later Turn goes
 * on without being refused and without doing again what a cut Turn left unanswered; the
 * conversation and the position are saved together, in one change. A Turn that settles no
 * position leaves the one before it, and a Session whose first Turn settled none starts a new
 * conversation with its next Turn. A conversation other than the one the Turn resumed, as when
 * the Harness started the Turn afresh, is a new Harness Conversation of the Session, which the
 * Turn ran on.
 */
interface ResumePositionMoved {
  readonly _tag: "ResumePositionMoved";
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
  readonly position: string;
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
  /** The subagent that made it, or null when the Harness's main agent did. */
  readonly subagent: SubagentOfItem | null;
  readonly content: ItemContent;
  /** How it closed, or null while it is open. */
  readonly closing: ItemClosing | null;
}

/**
 * The Harness ended its work. Only the end of the Harness's main agent counts; a subagent's
 * end does not. It ends the Turn, unless it completed the work while a message sent into the
 * Turn is still untaken: the Harness then takes that message next and reports another end,
 * whose usage counts from this one.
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
 * Whether the Harness Adapter holds the stream open after the end of the Turn on it, so that
 * the stream can carry a further Turn, as while a Background Task runs. A stream is not held until its Harness Adapter says so;
 * DM Bench ends a stream that is not held once no Turn runs on it. A Harness Adapter that says
 * it no longer holds the stream still carries the next Turn DM Bench handed it before.
 */
interface StreamHeld {
  readonly _tag: "StreamHeld";
  readonly held: boolean;
}

/**
 * The Harness started a Turn by itself, with no message of the user's, while no Turn runs on
 * the stream, as when a Background Task's end or notice set it to work: with that Background
 * Task, by the id of its Session Item, or null when the Harness did not tell which. What the
 * Harness reports after it belongs to that Turn, which ends as any Turn does. DM Bench takes it
 * only from a Harness Adapter that declares the Capability for background tasks, while the
 * stream is open and no Turn runs on it; else it passes it over.
 */
interface TurnStarted {
  readonly _tag: "TurnStarted";
  readonly task: SessionItemId | null;
}

/**
 * The Harness told, while a Turn it started by itself runs, which Background Task's end or
 * notice opened it, by the id of the task's Session Item, as when it did not tell at the Turn's
 * start. DM Bench takes it only for a Turn the Harness started by itself, which names that task
 * from then on.
 */
interface TurnOpenedBy {
  readonly _tag: "TurnOpenedBy";
  readonly task: SessionItemId;
}

/**
 * The Harness named its conversation as a rename command the user sent in the Turn told it: the
 * name it then gave the conversation, in its words. DM Bench takes it as the Session's title set
 * by the user and as the name last written into that Harness Conversation, so that it writes
 * nothing back. A Harness Adapter reports it only for a rename command the user sent; a name the
 * Harness announces at any other time renames nothing.
 */
interface ConversationNamed {
  readonly _tag: "ConversationNamed";
  readonly name: string;
}

/** What a Harness reports of a Turn that runs on the stream. */
export type TurnReport =
  | ResumePositionMoved
  | MessageTaken
  | ItemReported
  | TurnOpenedBy
  | TurnEnded;

/** What a Harness reports of itself in the Working Folder of the stream. */
export type DeclarationReport = HarnessAnswered | SlashCommandsChanged;

/**
 * What a Harness reports along the stream a Turn's start opens. A Background Task is reported
 * as a Session Item of the Turn that runs as it is first reported, only by a Harness Adapter
 * that declares the Capability for background tasks, and only while it is open or as it closes;
 * a later report of it belongs to that Turn, also after the Turn's end and while no Turn runs.
 * So does what the subagent of a Background Task reports, named by the tool call that started
 * that subagent (`toolCall`), a Harness Request among it. A Turn's end leaves its open
 * Background Tasks open, with what their subagents reported still open; the stream's end closes
 * them as cancelled, apart from the Host's stop, which leaves them to the Host's next start.
 */
export type HarnessReport =
  | TurnReport
  | DeclarationReport
  | StreamHeld
  | TurnStarted
  | ConversationNamed;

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

/** What naming an existing Harness Conversation is handed. */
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

export interface HarnessAdapter {
  /** The Harness's name, as the interface shows it. */
  readonly name: string;
  /**
   * What the Harness can do. With `messageWhileTurnRuns`, the Host hands a message sent while
   * a Turn runs to that Turn; without it, the Host refuses such a message. With
   * `backgroundTasks`, the Host takes the Background Tasks and the Turns the Harness starts by
   * itself, and hands it the user's stop of one task; without it, it passes them over.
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
   * takes there, without a message, so that it costs no usage; null when it cannot say, as when
   * it is missing or gives no answer within a limited time. Interrupting it, as the Host's stop
   * does, ends what it started within a limited time. The Host asks once in its run for each
   * folder, when a Client first needs it, and never at its start.
   */
  readonly askDeclarations: (workingFolder: string) => Effect.Effect<HarnessAnswer | null>;
  /**
   * Starts a Turn and opens the stream of what the Harness reports, taking the `inputs` of the
   * Turn that runs on it. The stream may go on after the Turn's end, while the Harness Adapter
   * holds it open, and carry a further Turn, which a message sent meanwhile starts; DM Bench
   * ends it once no Turn runs on it and it is not held. A Harness Request is reported as an
   * open Session Item, and its Turn waits on it until its answer arrives among the inputs.
   * Ending the stream, early or after a Turn ended, stops everything the Harness Adapter runs
   * for it and waits a limited time for the Harness's processes to end. A stop ends the Turn
   * that runs as interrupted within a limited time, also when it arrives before the Harness
   * has started.
   */
  readonly runTurn: (
    start: TurnStart,
    inputs: Stream.Stream<StreamInput>,
  ) => Stream.Stream<HarnessReport>;
  /**
   * Makes a title for a Session's first message, as the Harness's answer to the instruction;
   * DM Bench cleans the answer. It runs beside the Session's Turn, never sees the Turn's
   * answer, and keeps nothing of its own, such as a Harness Conversation. It is bounded in
   * time: the Host gives it up at its limit, and interrupting it, as the Host's stop does, ends
   * what it started within a limited time, also while it is starting. A Harness Adapter
   * without it is a Harness that cannot make a title, and the Session keeps its first message,
   * cut short.
   */
  readonly makeTitle?: (asked: TitleAsked) => Effect.Effect<string, TitleNotMade>;
  /**
   * Writes a name into an existing Harness Conversation, where the Harness lists its
   * conversations. DM Bench calls it only while the Session has no open stream, so that no
   * process of the Harness has the conversation open. It is bounded in time: the Host gives it
   * up at its limit. A Harness Adapter without it is a Harness whose conversations cannot be
   * named, and DM Bench writes nothing into them.
   */
  readonly nameConversation?: (
    naming: ConversationNaming,
  ) => Effect.Effect<void, ConversationNotNamed>;
}

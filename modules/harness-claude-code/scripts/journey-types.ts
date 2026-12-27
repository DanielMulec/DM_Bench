import type { HostClient } from "@dm-bench/core/client";
import type {
  OptionPicks,
  PermissionMode,
  SessionId,
  SessionItemId,
  SessionRow,
  SessionSettings,
  SessionUpdate,
  SettingsOfSession,
  WholeSession,
} from "@dm-bench/core/shapes";
import type { Duration, Effect } from "effect";

/**
 * How the journey answers a Harness Request: a permission with an allow or a denial, a plan
 * approval with an approval or by asking to keep planning, a question by picking for each
 * question its first option, or its first two where it allows several, or any request by
 * stopping its Turn.
 */
export type RequestReply = "allow" | "deny" | "approve" | "keepPlanning" | "pick" | "stop";

/** What the journey hands what it does between the first Turn and the second. */
export interface BetweenTurns {
  readonly client: HostClient;
  readonly sessionId: SessionId;
  /** The Harness's own id of the first Turn's Harness Conversation, once it reported one. */
  readonly conversationId: string | null;
  /** The scratch folder, the Project's folder. */
  readonly workingFolder: string;
  /**
   * Waits until the list told the Session a second title after the first message's, or the
   * time for it is up; the titles it told so far, each once, in their order.
   */
  readonly awaitTitle: Effect.Effect<ReadonlyArray<string>>;
}

export interface JourneyOptions {
  /** The Permission Mode the Session is set to before its first message; its own when not named. */
  readonly permissionMode?: PermissionMode;
  /** Whether Plan is on in the Session; off when not named. */
  readonly plan?: boolean;
  /**
   * The picks of Harness Options the Session is set to once Claude Code's start-up answer
   * declared them, as Claude Code names their values; each option is on Default when not named.
   */
  readonly picks?: OptionPicks;
  /**
   * Rules of Claude Code's own that ask about a tool, such as `Write`, written into the
   * scratch folder's own settings of Claude Code, as a user's settings would hold them.
   */
  readonly askRules?: ReadonlyArray<string>;
  /**
   * How the Harness Requests are answered once they are open, the first with the first reply,
   * each later one with the next, and the last reply for all the rest; none is answered when
   * none is named.
   */
  readonly replies?: ReadonlyArray<RequestReply>;
  /**
   * The words a denial or keeping on planning gives, or the own answer of picking, which
   * answers the last question in place of its options.
   */
  readonly words?: string;
  /**
   * How long each Harness Request waits before it is answered, so that requests that come
   * close together wait at once; it is answered as soon as it is open when not named.
   */
  readonly replyAfter?: Duration.Duration;
  /**
   * Stops the first Turn as the user does once its answer streams, and sends the next
   * message once that Turn has ended and its Claude Code processes are gone.
   */
  readonly stopFirstTurn?: boolean;
  /**
   * A message sent into the first Turn while it runs: once a tool call of it runs, or once its
   * answer streams; with `thenStop`, the Turn is stopped as the user does once the message is
   * saved, and the next message is sent once that Turn has ended and its Claude Code
   * processes are gone.
   */
  readonly sendWhileRunning?:
    | {
        readonly text: string;
        readonly when: "toolRuns" | "answerStreams";
        readonly thenStop?: boolean;
      }
    | undefined;
  /**
   * Moves the file in which Claude Code keeps the Harness Conversation of the first Turn out
   * of Claude Code's folders before the second message is sent, as when Claude Code has
   * removed it, so that the next Turns resume a conversation that is gone.
   */
  readonly loseConversation?: boolean;
  /** Done once the first Turn has ended, before the second message is sent. */
  readonly betweenTurns?: (between: BetweenTurns) => Effect.Effect<void>;
  /**
   * What cuts the last Turn once its answer streams, if anything: `stopHost` stops the Host
   * and then starts a Host again on the same Data Folder to read the Session as it holds it;
   * `delete` writes a file of the Project's own into the scratch folder before the first
   * message, deletes the Session, and reads what the Host holds of it before the Host stops.
   */
  readonly cutLastTurn?: "stopHost" | "delete";
  /**
   * Once the last Turn has ended, waits for the title Claude Code makes for the first message
   * before the Host stops: until the list tells the Session a second title after the first
   * message's, or the Host's limit for the title call, with some room, is up.
   */
  readonly awaitTitle?: boolean;
}

export interface JourneyResult {
  /** What the Session's settings told once Claude Code's start-up answer arrived, if it did. */
  readonly declaredAtStart: SettingsOfSession | undefined;
  /** The `claude` processes still running a while after Claude Code's start-up answer arrived. */
  readonly leftAfterStartUp: ReadonlyArray<string>;
  /** Every update the Session's stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<SessionUpdate>;
  /** The ids under which the messages were sent, in their order. */
  readonly messageIds: ReadonlyArray<SessionItemId>;
  /** With `sendWhileRunning`, the id under which the message was sent into the first Turn. */
  readonly sentIntoId: SessionItemId | undefined;
  /** The `claude` processes seen while the answer to the last message streamed. */
  readonly runningDuringTurn: ReadonlyArray<string>;
  /**
   * With `stopFirstTurn` or a stop after `sendWhileRunning`, the `claude` processes seen when
   * the user stopped the first Turn.
   */
  readonly runningWhenStopped: ReadonlyArray<string>;
  /**
   * With `stopFirstTurn` or a stop after `sendWhileRunning`, the processes seen when the user
   * stopped the first Turn that still ran a while after the Turn had ended.
   */
  readonly leftAfterTurnStop: ReadonlyArray<string>;
  /**
   * The processes left after the Host stopped: those seen while the answer streamed that
   * still run, wherever they now hang, and any `claude` process still below this one.
   */
  readonly leftAfterStop: ReadonlyArray<string>;
  /** With `cutLastTurn: "stopHost"`, the Session as the Host started again holds it. */
  readonly afterRestart: WholeSession | undefined;
  /** What the Session was set to once its last Turn had ended; none once it was deleted. */
  readonly settingsAfter: SessionSettings | undefined;
  /** Every row of the Session the list told while the Host ran, in their order. */
  readonly rowsTold: ReadonlyArray<SessionRow>;
  /** The scratch folder Claude Code worked in, by each of its paths. */
  readonly workingFolder: ReadonlyArray<string>;
  /**
   * What the scratch folder, empty at first but for Claude Code's settings that `askRules`
   * wrote, held after the Host stopped.
   */
  readonly inWorkingFolder: ReadonlyArray<string>;
  /** What the scratch folder held as each reply was given, in the order of the replies. */
  readonly inWorkingFolderAtReplies: ReadonlyArray<ReadonlyArray<string>>;
  /** With `cutLastTurn: "delete"`, what was seen of the delete. */
  readonly deleted: DeleteSeen | undefined;
}

/** What the journey saw of a delete while the last answer streamed. */
export interface DeleteSeen {
  /** The `claude` processes seen as the delete was asked. */
  readonly runningAtDelete: ReadonlyArray<string>;
  /** Of those, the ones that still ran once the Host answered the delete. */
  readonly leftAtAnswer: ReadonlyArray<string>;
  /**
   * Whether the list, at a subscribe after the delete, still held the Session; undefined when
   * it did not begin with the whole list.
   */
  readonly listed: boolean | undefined;
  /** What opening the Session answered after the delete: its error's tag, or that it opened. */
  readonly opened: string;
}

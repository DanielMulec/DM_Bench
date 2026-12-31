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

import type { ProcessIdentity } from "./processes.ts";

/**
 * How the journey answers a Harness Request; `pick` picks each question's first options, `stop`
 * stops the Turn and `stopTask` the Background Task whose subagent asked, as Stop on its card
 * does.
 */
export type RequestReply =
  | "allow"
  | "allowForSession"
  | "deny"
  | "approve"
  | "keepPlanning"
  | "pick"
  | "stop"
  | "stopTask";

/** What the journey hands what it does between the first Turn and the second. */
export interface BetweenTurns {
  readonly client: HostClient;
  readonly sessionId: SessionId;
  /** The Harness's own id of the first Turn's Harness Conversation, once it reported one. */
  readonly conversationId: string | null;
  /** The scratch folder, the Project's folder. */
  readonly workingFolder: string;
  /** The titles the list told the Session, once it told a second or the time for it is up. */
  readonly awaitTitle: Effect.Effect<ReadonlyArray<string>>;
}

export interface JourneyOptions {
  /** The Permission Mode the Session is set to before its first message; its own when not named. */
  readonly permissionMode?: PermissionMode;
  /** Whether Plan is on in the Session; off when not named. */
  readonly plan?: boolean;
  /** Whether Project Trust is on, as the Settings page sets it; on when not named. */
  readonly projectTrust?: boolean;
  /**
   * The picks of Harness Options the Session is set to, as Claude Code names their values;
   * `cheapPicks` when not named, and none, which is Default, when named empty.
   */
  readonly picks?: OptionPicks;
  /** Rules of Claude Code's own that ask about a tool, such as `Write`, in the scratch folder. */
  readonly askRules?: ReadonlyArray<string>;
  /** Writes `foldersOwnCommand` into the scratch folder's commands before the Session opens. */
  readonly ownCommand?: boolean;
  /** The replies to the Harness Requests in their order, the last for all the rest. */
  readonly replies?: ReadonlyArray<RequestReply>;
  /** The words of a denial or of keeping on planning, or the own answer to the last question. */
  readonly words?: string;
  /** How long each Harness Request waits before it is answered. */
  readonly replyAfter?: Duration.Duration;
  /** Stops the first Turn as the user does once its answer streams. */
  readonly stopFirstTurn?: boolean;
  /** Stops the last Turn as the user does once its answer streams. */
  readonly stopLastTurn?: boolean;
  /** The Permission Mode the Session is set to once the first Turn has ended. */
  readonly modeAfterFirst?: PermissionMode;
  /**
   * After the last message's Turn, stops the first open Background Task as the user does, then the
   * others with "Stop all", each time waiting for them to close and for the Turns Claude Code
   * starts for them, then past the wait for a Turn of Claude Code's own, before the Host stops.
   */
  readonly stopTasks?: boolean;
  /**
   * After the last message's Turn, stops each open Background Task in the order they started,
   * each with its own Stop once the one before it closed and the Turns Claude Code started for it
   * ended, and waits past the wait for a Turn of Claude Code's own, before the Host stops.
   */
  readonly stopEachTask?: boolean;
  /**
   * A message sent into the first Turn while it runs, with the image files in `images`, each
   * stored over HTTP as the Window does; with `thenStop`, the Turn is stopped.
   */
  readonly sendWhileRunning?:
    | {
        readonly text: string;
        readonly when: "toolRuns" | "answerStreams";
        readonly thenStop?: boolean;
        readonly images?: ReadonlyArray<string>;
      }
    | undefined;
  /** Takes the first Turn's conversation file from Claude Code before the second message. */
  readonly loseConversation?: boolean;
  /** Done once the first Turn has ended, before the second message is sent. */
  readonly betweenTurns?: (between: BetweenTurns) => Effect.Effect<void>;
  /** What cuts the last Turn once its answer streams: the Host's stop, or the Session's delete. */
  readonly cutLastTurn?: "stopHost" | "delete";
  /** Waits for the title Claude Code makes for the first message before the Host stops. */
  readonly awaitTitle?: boolean;
  /** The image files the first message is sent with, each stored over HTTP as the Window does. */
  readonly images?: ReadonlyArray<string>;
  /**
   * After the last message's Turn, waits until no Background Task is open and no Turn runs, once a
   * Turn Claude Code started by itself has ended or a task was stopped, then past the wait for a
   * Turn of Claude Code's own before the Host stops, answering Harness Requests meanwhile.
   */
  readonly awaitBackground?: boolean;
}

export interface JourneyResult {
  /** What the Session's settings told once Claude Code's start-up answer arrived, if it did. */
  readonly declaredAtStart: SettingsOfSession | undefined;
  /** The `claude` processes still running a while after Claude Code's start-up answer arrived. */
  readonly leftAfterStartUp: ReadonlyArray<ProcessIdentity>;
  /** Every update the Session's stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<SessionUpdate>;
  /** The ids under which the messages were sent, in their order. */
  readonly messageIds: ReadonlyArray<SessionItemId>;
  /** With `sendWhileRunning`, the id under which the message was sent into the first Turn. */
  readonly sentIntoId: SessionItemId | undefined;
  /** The `claude` processes seen while the answer to the last message streamed. */
  readonly runningDuringTurn: ReadonlyArray<ProcessIdentity>;
  /** The `claude` processes seen when the user stopped the first Turn. */
  readonly runningWhenStopped: ReadonlyArray<ProcessIdentity>;
  /** Of those, the ones that still ran a while after the Turn had ended. */
  readonly leftAfterTurnStop: ReadonlyArray<ProcessIdentity>;
  /** How many milliseconds after the stop none of those ran any more; null while some did. */
  readonly goneAfterTheStopMillis: number | null;
  /** The `claude` processes left after the Host stopped. */
  readonly leftAfterStop: ReadonlyArray<ProcessIdentity>;
  /**
   * With `awaitBackground`, `stopTasks` or `stopEachTask`, the `claude` processes running past the
   * wait for a Turn of Claude Code's own after the background work, before the Host stopped.
   */
  readonly runningPastTheNoticeWait: ReadonlyArray<ProcessIdentity>;
  /** With `cutLastTurn: "stopHost"`, the Session as the Host started again holds it. */
  readonly afterRestart: WholeSession | undefined;
  /** What the Session was set to once its last Turn had ended; none once it was deleted. */
  readonly settingsAfter: SessionSettings | undefined;
  /** Every row of the Session the list told while the Host ran, in their order. */
  readonly rowsTold: ReadonlyArray<SessionRow>;
  /** The scratch folder Claude Code worked in, by each of its paths. */
  readonly workingFolder: ReadonlyArray<string>;
  /** What the scratch folder held after the Host stopped. */
  readonly inWorkingFolder: ReadonlyArray<string>;
  /** What the scratch folder held as each reply was given, in the order of the replies. */
  readonly inWorkingFolderAtReplies: ReadonlyArray<ReadonlyArray<string>>;
  /** With `cutLastTurn: "delete"`, what was seen of the delete. */
  readonly deleted: DeleteSeen | undefined;
}

/** What the journey saw of a delete while the last answer streamed. */
export interface DeleteSeen {
  /** The `claude` processes seen as the delete was asked. */
  readonly runningAtDelete: ReadonlyArray<ProcessIdentity>;
  /** Of those, the ones that still ran once the Host answered the delete. */
  readonly leftAtAnswer: ReadonlyArray<ProcessIdentity>;
  /** Whether the list still held the Session after the delete. */
  readonly listed: boolean | undefined;
  /** What opening the Session answered after the delete: its error's tag, or that it opened. */
  readonly opened: string;
}

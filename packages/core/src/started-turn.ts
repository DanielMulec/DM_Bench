import type { Effect, Exit } from "effect";

import type { TurnReport } from "./harness-contract.ts";
import type {
  Changes,
  ConversationWrite,
  ItemIdTaken,
  ItemWrite,
  SavedBeside,
  TurnWrite,
} from "./session-records/changes.ts";
import type {
  AnswerRefused,
  ItemClosing,
  PermissionMode,
  RequestAnswer,
  SessionId,
  SessionItemId,
  StopReason,
  TurnEndReason,
  TurnId,
  TurnUsage,
} from "./shapes.ts";

/** How DM Bench closes a Background Task left open: interrupted by the user's stop, else cancelled. */
export type TaskClosing = Extract<ItemClosing, "interrupted" | "cancelled">;

export interface TurnToRecord {
  readonly sessionId: SessionId;
  readonly workingFolder: string;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The message the Turn started with; null for a Turn the Harness started. */
  readonly message: ItemWrite | null;
  /**
   * When the Turn is saved with that message: before it is recorded, or in the step that saves the
   * message's first mark, so that one never handed over leaves nothing of the Turn.
   */
  readonly saved: "before" | "withTheFirstMark";
  readonly sessionHere: Effect.Effect<boolean>;
  /**
   * Owes the Turn's second Snapshot, run in the transaction that saves the Turn's end; not for one
   * whose first capture found no repository or no Git.
   */
  readonly oweSecondSnapshot: Effect.Effect<void>;
  /** Run in the transaction that saves the Turn's end, unless it `mayStartAgain`. */
  readonly onceOver: Effect.Effect<void>;
}

export interface TurnEnding {
  readonly reason: TurnEndReason;
  readonly message: string | null;
  readonly stopReason: StopReason | null;
  readonly usage: TurnUsage | null;
}

export type MessageTaking =
  | { readonly _tag: "saved" }
  | { readonly _tag: "turnEnded" }
  | { readonly _tag: "requestOpen"; readonly request: SessionItemId }
  | { readonly _tag: "permissionModeChanged" };

/** The user's answer to a Harness Request, as `StartedTurn.saveAnswer` saves it. */
interface AnswerToSave {
  /** The Harness Request, closed with the answer. */
  readonly answered: ItemWrite;
  /** The Turn that holds it, which can be another than the one that runs. */
  readonly holder: Pick<StartedTurn, "noteAnswered">;
  /** Whether the Permission Mode of the Turn that runs is not known from the answer on. */
  readonly losesItsMode: boolean;
}

/** A Turn that DM Bench started, from the moment its message is saved. */
export interface StartedTurn {
  readonly id: TurnId;
  /**
   * Saves a report of the Turn. Its end closes what `RecordedItems.closeAtTheEnd` says, no Background
   * Task's; a failed one holds the queue. A task's end closes its subagent's open items, its requests not
   * where `requestsStay`. Another conversation than its own starts a new one, for later Turns too.
   */
  readonly take: (report: TurnReport, requestsStay?: boolean) => Effect.Effect<void>;
  /** Saves what changed of the Turn and its Session Items since the last save. */
  readonly save: Effect.Effect<void>;
  /** Whether the Turn has ended: its end is taken, and saved or being saved. */
  readonly ended: () => boolean;
  /**
   * Whether another Turn may do what this one was to: it failed with no message handed to a Harness, for
   * no reason known that the next would meet again, and nothing had asked it to stop.
   */
  readonly mayStartAgain: () => boolean;
  /** Whether the Host's stop cut the Turn, which stays open for the Host's next start. */
  readonly cutByHost: () => boolean;
  /** The Harness Conversation the Turn runs on, as it stands. */
  readonly conversation: () => ConversationWrite;
  /**
   * Ends the Turn once its stream ended before the Turn's end, as `reported` says: at an end it
   * held up when the Harness Adapter stopped without failing, else as failed with no message,
   * since only the Harness writes an end's message. After the Host's stop it stays open.
   */
  readonly afterTheHarness: (reported: Exit.Exit<void>) => Effect.Effect<void>;
  /**
   * Saves a further message open in the Turn, with `keep`, unless it has ended, a Harness Request of
   * it waits, or it runs in another mode than the Session is set to. A saved one holds a completed end up
   * until the Harness took it or is known never to have read it.
   */
  readonly saveMessage: (
    message: ItemWrite,
    sessionsMode: PermissionMode,
    beside: Pick<Changes, "items" | "queue" | "sentWith"> & Pick<SavedBeside<never>, "keep">,
  ) => Effect.Effect<MessageTaking, ItemIdTaken>;
  /** The Permission Mode the Turn runs in, as last known; null while it is not known. */
  readonly permissionMode: () => PermissionMode | null;
  /** Saves the Permission Mode the Turn runs in from now on; a failure leaves it in the one it had. */
  readonly runsIn: (permissionMode: PermissionMode) => Effect.Effect<void>;
  /** The Harness Request of the Turn with that id that waits for its answer, if one does. */
  readonly openRequest: (id: SessionItemId) => ItemWrite | undefined;
  readonly answerGiven: (id: SessionItemId) => RequestAnswer | null;
  /**
   * Saves an answer, and that this Turn's Permission Mode is not known from now on where the answer
   * says so, as `beside` admits it, all in one transaction; whether it was admitted. A failure of any
   * leaves the Harness Request open and the Turn in the mode it had.
   */
  readonly saveAnswer: (
    answer: AnswerToSave,
    beside: SavedBeside<AnswerRefused>,
  ) => Effect.Effect<boolean, AnswerRefused>;
  /**
   * Takes a Harness Request of the Turn as saved with its answer, which no later report of it changes:
   * neither one that the Harness gave it up, nor one with another answer.
   */
  readonly noteAnswered: (answered: ItemWrite) => void;
  /**
   * Hands the Turn the Host's stop with `handTheStop`, in one step with the check that its end is
   * not saved yet. The interrupted end that follows is no end of the Turn's: what the Harness
   * reports is saved and the Turn stays open, to be ended as cut at the Host's next start.
   */
  readonly stopForHost: (handTheStop: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Notes that the user's stop, a delete's or the Host's was handed to the Turn, from when a
   * completed end it held up no longer counts: it is interrupted, or left open as the Host stops.
   */
  readonly stopBegun: () => void;
  /**
   * Closes those of the `tasks` the Turn still holds open as `closing` says, with their subagents' Session
   * Items still open, and saves them, as when a Turn the user stopped on their stream ends, or that
   * stream does; tasks closed already stay as they are. A Turn's own end leaves them open.
   */
  readonly closeTasks: (
    closing: TaskClosing,
    tasks: ReadonlySet<SessionItemId>,
  ) => Effect.Effect<void>;
  /**
   * Captures the Turn's first Snapshot, or why it has none, for its next save, once `after` is
   * done within the first Snapshot's limit, before the message is handed to the Harness; once only,
   * and to its end once begun. A Snapshot of a Turn that is gone keeps no ref.
   */
  readonly captureBefore: (after: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Saves that a message is about to be handed to the Harness Adapter, from when it
   * counts as possibly handed over (ADR 0025); false, and nothing is saved, once the Turn is over.
   */
  readonly handing: (message: SessionItemId) => Effect.Effect<boolean>;
  /**
   * Saves that the Harness never read a message, unless that is known, also after the Turn's end,
   * which stays: the message then goes back to the queue as at that end. Where none holds a completed end up any more, the Turn ends, unless `keepEndHeld`:
   * its stream's own end then decides, which can be a failure (`afterTheHarness`). `keep` is saved with it.
   */
  readonly neverRead: (
    message: SessionItemId,
    keepEndHeld: boolean,
    keep?: Effect.Effect<void>,
  ) => Effect.Effect<void>;
  /** Whether an end the Harness reported is held up, as `neverRead` and `afterTheHarness` have it. */
  readonly holdsAnEnd: () => boolean;
  /** Whether a message of the Turn provably never reached the Harness. */
  readonly neverHanded: (message: SessionItemId) => boolean;
  /** Whether the Harness Adapter reported a message never read, and it was not handed over since. */
  readonly reportedNeverRead: (message: SessionItemId) => boolean;
  /**
   * Notes that the Turn goes on on a new stream: its messages never handed over are owed again, and
   * those sent into it that were possibly handed over close, and are saved with `keep`. A completed
   * end it held up was of the stream before, and no longer counts.
   */
  readonly movesOn: (keep: Effect.Effect<void>) => Effect.Effect<void>;
}

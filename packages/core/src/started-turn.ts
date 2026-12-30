import type { Effect, Exit } from "effect";

import type { TurnReport } from "./harness-contract.ts";
import type {
  ConversationWrite,
  ItemIdTaken,
  ItemWrite,
  SentWith,
  TurnWrite,
} from "./session-records/changes.ts";
import type {
  AnswerRefused,
  ItemClosing,
  PermissionMode,
  SessionId,
  SessionItemId,
  TurnId,
} from "./shapes.ts";

/** How DM Bench closes a Background Task left open: interrupted by the user's stop, else cancelled. */
export type TaskClosing = Extract<ItemClosing, "interrupted" | "cancelled">;

export interface TurnToRecord {
  readonly sessionId: SessionId;
  readonly workingFolder: string;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The message the Turn started with, as saved; null for a Turn the Harness started. */
  readonly message: ItemWrite | null;
}

/**
 * What saving a further message into a Turn came to; a saved one has the title it gave the
 * Session as its first message with words.
 */
export type MessageTaking =
  | { readonly _tag: "saved"; readonly firstTitle: string | null }
  | { readonly _tag: "turnEnded" }
  | { readonly _tag: "requestOpen" }
  | { readonly _tag: "permissionModeChanged" };

/** A Turn that DM Bench started, from the moment its message is saved. */
export interface StartedTurn {
  readonly id: TurnId;
  /**
   * Saves what the Harness reported of the Turn. Its end closes its open Session Items as
   * `RecordedItems.closeAtTheEnd` says, no Background Task's; a failed one holds the queue. A resume
   * position in another conversation starts a new one, so that the Turns before keep theirs.
   */
  readonly take: (report: TurnReport) => Effect.Effect<void>;
  /** Saves what changed of the Turn and its Session Items since the last save. */
  readonly save: Effect.Effect<void>;
  /** Whether the Turn has ended: its end is taken, and saved or being saved. */
  readonly ended: () => boolean;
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
    setTo: SentWith & { readonly permissionMode: PermissionMode },
    keep: Effect.Effect<void>,
  ) => Effect.Effect<MessageTaking, ItemIdTaken>;
  /** The Permission Mode the Turn runs in, as last known; null while it is not known. */
  readonly permissionMode: () => PermissionMode | null;
  /** Saves the Permission Mode the Turn runs in from now on; a failure leaves it in the one it had. */
  readonly runsIn: (permissionMode: PermissionMode) => Effect.Effect<void>;
  /**
   * Saves that the Turn's Permission Mode is not known from now on, where `admits` says yes, and
   * `keep` in either case, all in one transaction in that order; whether it was admitted. A failure
   * of any leaves the Turn in the mode it had.
   */
  readonly losesItsMode: (
    admits: Effect.Effect<boolean, AnswerRefused>,
    keep: Effect.Effect<void>,
  ) => Effect.Effect<boolean, AnswerRefused>;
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
   * Closes the Turn's Background Tasks still open as `closing` says, with their subagents' Session
   * Items still open, and saves them, as when a Turn the user stopped on their stream ends, or that
   * stream does; tasks closed already stay as they are. A Turn's own end leaves them open.
   */
  readonly closeTasks: (closing: TaskClosing) => Effect.Effect<void>;
  /**
   * Captures the Turn's first Snapshot, or why it has none, for its next save, once `after` is
   * done within the first Snapshot's limit, before the message is handed to the Harness; once only,
   * and to its end once begun. A Snapshot of a Turn that is gone keeps no ref.
   */
  readonly captureBefore: (after: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Saves that a message of the user's is about to be handed to the Harness Adapter, from when it
   * counts as possibly handed over (ADR 0025); false, and nothing is saved, once the Turn is over.
   */
  readonly handing: (message: SessionItemId) => Effect.Effect<boolean>;
  /**
   * Saves that the Harness never read a message, unless that is known, also after the Turn's end,
   * which stays: the message then goes back to the queue as at that end. Where none holds a completed end up any more, the Turn ends, unless `keepEndHeld`:
   * its stream's own end then decides, which can be a failure (`afterTheHarness`).
   */
  readonly neverRead: (message: SessionItemId, keepEndHeld: boolean) => Effect.Effect<void>;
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
  /**
   * Once the Turn's end is saved, captures its second Snapshot and list of changes and saves both,
   * uninterruptibly, once only; nothing for a Turn the Host cut, captured at the Host's next start,
   * nor for one whose first capture found no repository or no Git.
   */
  readonly captureAfter: Effect.Effect<void>;
}

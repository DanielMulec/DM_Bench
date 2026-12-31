import { Data } from "effect";
import type { Effect } from "effect";

import type { SubagentOfItem } from "../harness-contract.ts";
import type {
  HarnessStarted,
  ItemClosing,
  ItemContent,
  NotSentReason,
  OptionPicks,
  PermissionMode,
  QueuedMessage,
  QueuedMessageId,
  QueueMove,
  SessionItemId,
  StopReason,
  StoredImage,
  TurnEndReason,
  TurnChanges,
  TurnId,
  TurnSnapshots,
  TurnUsage,
} from "../shapes.ts";

/** A Session Item as it is to be saved; its place in the order is given at its first save. */
export interface ItemWrite {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly turnId: TurnId | null;
  readonly closing: ItemClosing | null;
  /** The subagent that made it, or null when the main agent or the user did. */
  readonly subagent: SubagentOfItem | null;
  readonly content: ItemContent;
}

/** A Turn as it is to be saved, on the Harness Conversation with the id `conversation`. */
export interface TurnWrite {
  readonly id: TurnId;
  readonly conversation: string;
  /** Milliseconds since 1970. */
  readonly startedAt: number;
  readonly end: {
    readonly at: number;
    readonly reason: TurnEndReason;
    readonly message: string | null;
    readonly stopReason: StopReason | null;
    readonly notSent: NotSentReason | null;
  } | null;
  readonly usage: TurnUsage | null;
  /** Its Snapshots or why it lacks them, null before its first capture. */
  readonly snapshots: TurnSnapshots | null;
  /** The list of its changes, null until both its Snapshots are there. */
  readonly changes: TurnChanges | null;
  /** How the Harness started it by itself; null for a Turn a message of the user's started. */
  readonly harnessStarted: HarnessStarted | null;
  /** The Permission Mode it runs in, as last known; null while it is not known. */
  readonly permissionMode: PermissionMode | null;
  /** The cut Turn it goes on with, where DM Bench's own message started it. */
  readonly continues?: TurnId;
}

/** A Harness Conversation of a Session, by DM Bench's own id for it. */
export interface ConversationWrite {
  readonly id: string;
  readonly harness: string;
  /** The Harness's own id of the conversation, once the Harness has named it. */
  readonly conversationId: string | null;
  /** The position to resume it at, as the Harness last reported it. */
  readonly resumeAt: string | null;
}

/** What a Session was set to as a message was sent, which the message keeps while it waits. */
export interface SentWith {
  readonly picks: OptionPicks;
  readonly plan: boolean;
}

type QueuedWrite = Pick<QueuedMessage, "id" | "images" | "sentBy" | "text"> & SentWith;

/**
 * What a save changes of the Session's queue. A message back from its Turn waits where it was sent,
 * behind those sent before it.
 */
export type QueueChange =
  | {
      readonly _tag: "AddedLast";
      readonly message: QueuedWrite;
      /**
       * Whether it goes out although the queue is held or another question a restart left open waits
       * for its answer, until the queue is held anew.
       */
      readonly skipsHold?: boolean;
    }
  | { readonly _tag: "BackFromItsTurn"; readonly item: SessionItemId }
  | { readonly _tag: "Taken" | "Removed"; readonly message: QueuedMessageId }
  | {
      readonly _tag: "Edited";
      readonly message: QueuedMessageId;
      readonly text: string;
      readonly images: ReadonlyArray<StoredImage>;
    }
  | {
      readonly _tag: "Moved";
      readonly message: QueuedMessageId;
      readonly to: QueueMove | "front";
    }
  | {
      readonly _tag: "Held";
      /** The message whose Turn would end the open Background Tasks, where that holds the queue. */
      readonly byWaitingForTasks: QueuedMessageId | null;
    }
  | { readonly _tag: "Released" };

/** What one save changes. `newItems` must not be in the Session yet. */
export interface Changes {
  readonly conversations?: ReadonlyArray<ConversationWrite>;
  readonly turns?: ReadonlyArray<TurnWrite>;
  /** The running Turn that the user stops, whose end is still to come. */
  readonly stopping?: TurnId;
  readonly items?: ReadonlyArray<ItemWrite>;
  readonly newItems?: ReadonlyArray<ItemWrite>;
  /** What the Session is set to as the messages of the user's in `newItems` are sent. */
  readonly sentWith?: SentWith;
  /** Messages of the user's that the Harness confirmed, whose second mark is saved (ADR 0025). */
  readonly confirmed?: ReadonlyArray<SessionItemId>;
  /** Written in their order, after everything else. */
  readonly queue?: ReadonlyArray<QueueChange>;
}

/** A Session Item that was to be new already is in its Session. */
export class ItemIdTaken extends Data.TaggedError("ItemIdTaken")<{
  readonly id: SessionItemId;
}> {}

export interface Saved {
  /**
   * The title the save gave the Session from the first message it saved, or null when it gave
   * none, as when it held no first message or the Session already had a title.
   */
  readonly firstTitle: string | null;
  /** Whether the save was admitted, as every one is that comes with no check of its own. */
  readonly admitted: boolean;
}

/** What goes into the transaction of a save, beside its changes. */
export interface SavedBeside<E> {
  /** Runs last, also where the changes are not admitted, with what the save came to. */
  readonly keep: (saved: Saved) => Effect.Effect<void>;
  /** Runs first: where it says no, the changes are not written, and where it fails nothing is. */
  readonly admits?: Effect.Effect<boolean, E>;
}

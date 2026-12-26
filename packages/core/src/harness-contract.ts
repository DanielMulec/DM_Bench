/**
 * The Harness Contract: what every Harness Adapter offers to the rest of DM Bench, whichever
 * Harness it drives (ADR 0003). It holds what the paths built so far use; each later spec
 * adds what it uses.
 */
import type { Stream } from "effect";

import type {
  ItemClosing,
  ItemContent,
  SessionItemId,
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

/**
 * What a Turn starts with: a message, handed to the Harness in a Working Folder, on a new
 * Harness Conversation or on one it resumes.
 */
export interface TurnStart {
  /** The folder the Harness works in. */
  readonly workingFolder: string;
  /** The user's message, under the id of the Session Item its Client made. */
  readonly message: { readonly id: SessionItemId; readonly text: string };
  /** The Harness Conversation to resume, or null to start a new one. */
  readonly resume: ResumedConversation | null;
}

/**
 * The user stopped the Turn. The Harness ends it as interrupted and keeps in its Harness
 * Conversation that the user stopped it; what the Turn did so far stays.
 */
export interface StopTurn {
  readonly _tag: "StopTurn";
}

/**
 * What a running Turn takes from DM Bench while it runs, in the order DM Bench hands it
 * over. A running Turn takes three inputs: a further message, the answer to a Harness
 * Request, and a stop; the stop is the one built so far.
 */
export type TurnInput = StopTurn;

/** The Harness named the Harness Conversation the Turn runs on. */
export interface ConversationNamed {
  readonly _tag: "ConversationNamed";
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
}

/**
 * The Harness Conversation moved on: a later Turn resumes it at this position. The position
 * is the Harness's own; no code outside its Harness Adapter reads it.
 */
export interface ResumePositionMoved {
  readonly _tag: "ResumePositionMoved";
  readonly position: string;
}

/** The Harness took the user's message, which it names by the raw id it gives. */
export interface MessageTaken {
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
 * The Harness ended the Turn. Only the end of the Harness's main agent ends it; a
 * subagent's end does not.
 */
export interface TurnEnded {
  readonly _tag: "TurnEnded";
  readonly reason: TurnEndReason;
  /** The Harness's own words on why, when it gave any. */
  readonly message: string | null;
  /** The usage totals the Harness reported for the Turn, when it reported any. */
  readonly usage: TurnUsage | null;
}

/** What a Harness reports while a Turn runs. */
export type HarnessReport =
  | ConversationNamed
  | ResumePositionMoved
  | MessageTaken
  | ItemReported
  | TurnEnded;

export interface HarnessAdapter {
  /** The Harness's name, as the interface shows it. */
  readonly name: string;
  /**
   * Starts a Turn and streams what the Harness reports until the Turn ends, taking the
   * Turn's `inputs` while it runs. Ending the stream, early or after the Turn ended, stops
   * everything the Harness Adapter runs for the Turn and waits a limited time for the
   * Harness's processes to end. A stop ends the Turn as interrupted within a limited time,
   * also when it arrives before the Harness has started.
   */
  readonly runTurn: (
    start: TurnStart,
    inputs: Stream.Stream<TurnInput>,
  ) => Stream.Stream<HarnessReport>;
}

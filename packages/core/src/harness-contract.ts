/**
 * The Harness Contract: what every Harness Adapter offers to the rest of DM Bench, whichever
 * Harness it drives (ADR 0003). It holds what the paths built so far use; each later spec
 * adds what it uses.
 */
import type { Stream } from "effect";

import type { ItemClosing, ItemContent, SessionItemId, TurnEndReason } from "./shapes.ts";

/** What a Turn starts with: a message, handed to the Harness in a Working Folder. */
export interface TurnStart {
  /** The folder the Harness works in. */
  readonly workingFolder: string;
  /** The user's message, under the id of the Session Item its Client made. */
  readonly message: { readonly id: SessionItemId; readonly text: string };
}

/** The Harness named the Harness Conversation the Turn runs on. */
export interface ConversationNamed {
  readonly _tag: "ConversationNamed";
  /** The Harness's own id of the conversation. */
  readonly conversationId: string;
}

/** The Harness took the user's message, which it names by the raw id it gives. */
export interface MessageTaken {
  readonly _tag: "MessageTaken";
  readonly id: SessionItemId;
  readonly rawId: string | null;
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
  readonly content: ItemContent;
  /** How it closed, or null while it is open. */
  readonly closing: ItemClosing | null;
}

/** The Harness ended the Turn. */
export interface TurnEnded {
  readonly _tag: "TurnEnded";
  readonly reason: TurnEndReason;
  /** The Harness's own words on why, when it gave any. */
  readonly message: string | null;
}

/** What a Harness reports while a Turn runs. */
export type HarnessReport = ConversationNamed | MessageTaken | ItemReported | TurnEnded;

export interface HarnessAdapter {
  /** The Harness's name, as the interface shows it. */
  readonly name: string;
  /**
   * Starts a Turn and streams what the Harness reports until the Turn ends. Ending the
   * stream early stops everything the Harness Adapter runs for the Turn.
   */
  readonly runTurn: (start: TurnStart) => Stream.Stream<HarnessReport>;
}

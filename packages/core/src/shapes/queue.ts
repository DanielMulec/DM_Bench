import { Schema } from "effect";
import { QueuedMessageId } from "./ids.ts";
import { StoredImage } from "./images.ts";

/** A message the Host accepted and that waits until the Harness can take it: no Session Item yet. */
export class QueuedMessage extends Schema.Class<QueuedMessage, { readonly brand: unique symbol }>(
  "QueuedMessage",
)({
  id: QueuedMessageId,
  /** Empty for a message of images alone. */
  text: Schema.String,
  /** In the order they were attached. */
  images: Schema.Array(StoredImage),
  /** The access that sent it. */
  sentBy: Schema.String,
  /**
   * Whether its Turn needs a new stream, whose start would have ended a Background Task that was
   * open: then it is what holds the queue. Once no Background Task is open it waits for none.
   */
  waitsForBackgroundTasks: Schema.Boolean,
}) {}

/** A Session's Queued Messages as they stand, the one the Host takes next first. */
export class SessionQueue extends Schema.Class<SessionQueue, { readonly brand: unique symbol }>(
  "SessionQueue",
)({
  /** Whether the Host takes none until the queue is released; false for an empty queue. */
  held: Schema.Boolean,
  messages: Schema.Array(QueuedMessage),
}) {}

export const QueueMove = Schema.Literals(["up", "down"]);
export type QueueMove = typeof QueueMove.Type;

/**
 * What came of an edit, a removal or a move of a Queued Message. The other two changed nothing, as the
 * message no longer waited: `notQueued` for one that was not sent either, as after a removal.
 */
export const QueueChangeOutcome = Schema.Literals(["changed", "alreadySent", "notQueued"]);
export type QueueChangeOutcome = typeof QueueChangeOutcome.Type;

/**
 * What came of sending a Queued Message now: `waitsInFront` for one that no running Turn takes, and
 * `alreadySent` and `notQueued` as for a change of one.
 */
export const SendNowOutcome = Schema.Literals(["sent", "waitsInFront", "alreadySent", "notQueued"]);
export type SendNowOutcome = typeof SendNowOutcome.Type;

export const emptyQueue = new SessionQueue({ held: false, messages: [] });

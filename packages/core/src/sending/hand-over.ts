import type { TurnStart } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";

/** What a new stream starts a Turn with that `StartTurn` handed to an open stream. */
export type HandedStart = Omit<TurnStart, "resume">;

/**
 * Where the message of a Turn that `StartTurn` handed to an open stream is: still in the stream's
 * inputs or its first Snapshot (`pending`), with the Harness Adapter (`withAdapter`), or reported
 * never read by it (`unread`); `none` for every other Turn, and once one was handed on (ADR 0025).
 */
export type HandOver =
  | { readonly _tag: "none" }
  | { readonly _tag: "pending" | "withAdapter" | "unread"; readonly start: HandedStart };

export const noHandOver: HandOver = { _tag: "none" };

/** Its message left DM Bench for the Harness Adapter; the Harness may have read it from then. */
export const handedToTheAdapter = (handOver: HandOver): HandOver =>
  handOver._tag === "pending" ? { _tag: "withAdapter", start: handOver.start } : handOver;

/** The Harness Adapter reported the message `id` never read, for the Turn whose start it is. */
export const reportedUnread = (
  handOver: HandOver,
  id: SessionItemId,
  untakenStart: SessionItemId | null,
): HandOver =>
  handOver._tag === "withAdapter" && id === untakenStart
    ? { _tag: "unread", start: handOver.start }
    : handOver;

/** What a new stream starts the Turn with, while its message provably never reached the Harness. */
export const provablyUnread = (handOver: HandOver): HandedStart | undefined =>
  handOver._tag === "pending" || handOver._tag === "unread" ? handOver.start : undefined;

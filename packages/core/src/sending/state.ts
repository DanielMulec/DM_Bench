import { Effect } from "effect";
import type { Fiber, FiberSet, Semaphore } from "effect";

import type { HarnessSlot } from "../harness-slot.ts";
import type { Projects } from "../projects.ts";
import type { SessionRecords } from "../session-records.ts";
import type { Settings } from "../settings.ts";
import type { Snapshots } from "../snapshots.ts";
import type { SessionId } from "../shapes.ts";
import type { StoredImages } from "../stored-images.ts";
import type { OpenStream } from "./open-streams.ts";

/** What the operations of Sending share: the services they use and what runs per Session. */
export interface SendingState {
  readonly slot: HarnessSlot["Service"];
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  readonly settings: Settings["Service"];
  readonly snapshots: Snapshots["Service"];
  readonly images: StoredImages["Service"];
  /** The open streams, title calls, name writes and deletes, in a scope the Host's stop closes. */
  readonly running: FiberSet.FiberSet<void>;
  /**
   * The permit that orders the Sessions' messages, stops, answers and changes of what they are
   * set to, a change of whether a stream is held, the start of a name write, a delete's start
   * and the Host's stop.
   */
  readonly taking: Semaphore.Semaphore;
  /**
   * The open stream of each Session, from the moment the message of the Turn that opens it is
   * saved until it has ended.
   */
  readonly streams: Map<SessionId, OpenStream>;
  /**
   * The name write on its way of each Session, from its start: the Session's next Turn waits
   * for it, so that no Harness process has the conversation open while it is named.
   */
  readonly namings: Map<SessionId, Fiber.Fiber<void>>;
  /** The Sessions whose name write is queued and has not begun. */
  readonly queuedNamings: Set<SessionId>;
  /** The title call on its way of each Session, from its start. */
  readonly titleCalls: Map<SessionId, Fiber.Fiber<void>>;
  /** The delete on its way of each Session, from its start until the Session is removed. */
  readonly deletions: Map<SessionId, Fiber.Fiber<void>>;
  /** Whether the Host stops. */
  hostStops: boolean;
}

/**
 * The Session, unless the Host does not have it or, at the moment this is called, is deleting
 * it, which counts the same.
 */
export const sessionHere = (state: SendingState, sessionId: SessionId) =>
  state.deletions.has(sessionId) ? Effect.succeedNone : state.projects.session(sessionId);

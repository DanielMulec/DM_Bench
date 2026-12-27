import { Effect } from "effect";
import type { Fiber, FiberSet, Semaphore } from "effect";

import type { HarnessSlot } from "../harness-slot.ts";
import type { Projects } from "../projects.ts";
import type { SessionRecords } from "../session-records.ts";
import type { Settings } from "../settings.ts";
import type { SessionId } from "../shapes.ts";
import type { LastTurn } from "./running-turns.ts";

/** What the operations of Sending share: the services they use and what runs per Session. */
export interface SendingState {
  readonly slot: HarnessSlot["Service"];
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  readonly settings: Settings["Service"];
  /**
   * The running Turns, title calls, name writes and deletes, in a scope of their own, which
   * the Host's stop closes once its running Turns have ended.
   */
  readonly running: FiberSet.FiberSet<void>;
  /**
   * One message at a time is checked and saved under it, so that two cannot start two Turns;
   * a stop or an answer waits for a message before it, so that it reaches the Turn that
   * message started. Whether a Turn runs in a Session, before a name write, is read under it
   * too, and a delete and the Host's stop begin under it.
   */
  readonly taking: Semaphore.Semaphore;
  /**
   * The last Turn of each Session, from the moment its message is saved: its fiber, which a
   * new Turn waits for, since a Turn's end is saved before its Harness Adapter has stopped
   * what it ran; and its inputs, where an input that arrives while the Turn starts waits for
   * it.
   */
  readonly lastTurns: Map<SessionId, LastTurn>;
  /**
   * The name writes on their way, by Session, from the moment they start: the Session's next
   * Turn waits for its write, so that no Harness process has the conversation open while it
   * is named.
   */
  readonly namings: Map<SessionId, Fiber.Fiber<void>>;
  /**
   * The Sessions whose name write is queued and has not begun; while one is queued, a further
   * title change queues no other, since the write reads the newest title as it begins.
   */
  readonly queuedNamings: Set<SessionId>;
  /** The title call of each Session on its way, from its start, which a delete ends. */
  readonly titleCalls: Map<SessionId, Fiber.Fiber<void>>;
  /**
   * The deletes on their way, by Session, from their start until the Session is gone from the
   * database: meanwhile the Session takes no message, and a second delete waits.
   */
  readonly deletions: Map<SessionId, Fiber.Fiber<void>>;
  /** Whether the Host stops, from which on no Turn starts its Harness. */
  hostStops: boolean;
}

/**
 * The Session, unless the Host does not have it or is deleting it, which counts the same.
 * Read under the permit of `taking`, where a delete begins.
 */
export const sessionHere = (state: SendingState, sessionId: SessionId) =>
  state.deletions.has(sessionId) ? Effect.succeedNone : state.projects.session(sessionId);

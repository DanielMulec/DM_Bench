import { Effect } from "effect";
import type { Deferred, Fiber, FiberSet, Semaphore } from "effect";

import type { BenchSettingsStore } from "../bench-settings.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedWorkKindOf } from "../owed-work/kinds.ts";
import type { HarnessSlot } from "../harness-slot.ts";
import type { Projects } from "../projects.ts";
import type { Receipts } from "../receipts.ts";
import type { SessionRecords } from "../session-records.ts";
import type { Settings } from "../settings.ts";
import type { Snapshots } from "../snapshots.ts";
import type { SessionId, SessionItemId, TurnId } from "../shapes.ts";
import type { StoredImages } from "../stored-images.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { SendLane } from "./send-lane.ts";
import type { StartPlaces } from "./start-places.ts";
import type { OpenStream, StreamState } from "./stream-state.ts";

export interface SendingState {
  readonly slot: HarnessSlot["Service"];
  readonly projects: Projects["Service"];
  readonly receipts: Receipts["Service"];
  readonly records: SessionRecords["Service"];
  readonly settings: Settings["Service"];
  readonly benchSettings: BenchSettingsStore["Service"];
  readonly snapshots: Snapshots["Service"];
  readonly images: StoredImages["Service"];
  readonly owedWork: OwedWork["Service"];
  /** The kind of owed work that hands a message to a Harness (`handingOver`). */
  readonly handingOver: OwedWorkKindOf<{ readonly message: SessionItemId }>;
  /** The messages of each Session whose hand-over is on the list of owed work, from their save on. */
  readonly owedMessages: Map<SessionId, Map<SessionItemId, OwedMessage>>;
  /**
   * The open streams, the idle sweep, the asks whether a stream takes the next Turn, title calls,
   * name writes, second Snapshots and deletes, in a scope the Host's stop closes.
   */
  readonly running: FiberSet.FiberSet<unknown, unknown>;
  /** What is asked of a Session's messages waits here for its turn, before the permit of `taking`. */
  readonly inSendLane: SendLane;
  /**
   * The permit that orders the Sessions' messages, stops, answers and changes of what they are set
   * to, what a stream's reports change of it, the idle sweep, their titles, the hand-over of what is
   * owed to a stream, a delete's start and the Host's stop.
   */
  readonly taking: Semaphore.Semaphore;
  /**
   * The open stream of each Session, from the moment the message of the Turn that opens it is
   * saved until it has ended.
   */
  readonly streams: Map<SessionId, OpenStream>;
  /**
   * The stream that holds each Session's Harness Conversation, from its opening on the Harness Adapter,
   * or right before its run where it replaced another, until it has ended: nothing else writes into the
   * conversation's file meanwhile.
   */
  readonly holding: Map<SessionId, StreamState>;
  /** The Sessions whose next stream waits until the titles owed to the conversation's file are done. */
  readonly waitingForTheFile: Set<SessionId>;
  /** The name write on its way of each Session, from its start, which a delete waits for. */
  readonly namings: Map<SessionId, Fiber.Fiber<unknown, unknown>>;
  /** The title call on its way of each Session, from its start. */
  readonly titleCalls: Map<SessionId, Fiber.Fiber<unknown, unknown>>;
  /** The newest second Snapshot owed of each Session, from the save of its Turn's end until `settled`. */
  readonly secondSnapshots: Map<
    SessionId,
    { readonly turn: TurnId; readonly settled: Deferred.Deferred<void> }
  >;
  /** The delete on its way of each Session, from its start until the Session is removed. */
  readonly deletions: Map<SessionId, Fiber.Fiber<void>>;
  /** Where the continuations of all Sessions wait to start. */
  readonly startPlaces: StartPlaces;
  hostStops: boolean;
}

/**
 * The Session, unless the Host does not have it or, at the moment this is called, is deleting
 * it, which counts the same.
 */
export const sessionHere = (state: SendingState, sessionId: SessionId) =>
  state.deletions.has(sessionId) ? Effect.succeedNone : state.projects.session(sessionId);

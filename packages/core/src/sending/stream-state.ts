import { Clock, Deferred, Effect, Latch, Queue } from "effect";
import type { Fiber } from "effect";
import { randomUUID } from "node:crypto";

import type { HarnessStream, NameAnswer, StreamInput, TurnIdentity } from "../harness-contract.ts";
import type { ItemWrite } from "../session-records/changes.ts";
import type { SessionItemId } from "../shapes.ts";
import type { StartedTurn } from "../started-turn.ts";
import type { FirstMessage, OwedMessage, TryOutcome } from "./owed-message.ts";
import type { StreamTasks } from "./stream-tasks.ts";

/** The Turn that runs on a Session's open stream, or ran on it last, as Sending holds it. */
export interface StreamTurn {
  readonly started: StartedTurn;
  /** Which Turn it is to the Harness Adapter, as a message sent into it says. */
  readonly identity: TurnIdentity;
  /**
   * Whether a stop was asked of the Turn, after which neither it nor a Background Task's subagent on
   * its stream takes an answer.
   */
  stopping: boolean;
  /** Whether that stop was handed to the Harness Adapter. */
  stopHanded: boolean;
  /** Done once `stopping` is. */
  readonly stopAsked: Deferred.Deferred<void>;
  /**
   * Whether no other stream takes the Turn any more, as going on was switched off by when the Harness told
   * that it never read its message. No stop: its own stream goes on with it, and takes the user's.
   */
  retryWithdrawn: boolean;
  /**
   * The message the Turn started with, the user's or DM Bench's own, until the Harness reports it
   * taken; null for a Turn the Harness started, and once it is taken.
   */
  untakenStart: SessionItemId | null;
  /**
   * Whether a Turn the Harness started by itself was passed over while this Turn's message was
   * untaken, as when the Harness had begun it as the message was handed over: the next end the
   * Harness reports before it takes the message is that Turn's, and is passed over.
   */
  overtook: boolean;
  /**
   * The plan approval whose Permission Mode the Turn waits for the Harness to take, while its mode
   * is not known; null for none.
   */
  pendingModeRequest: SessionItemId | null;
  /** The message it started with; null for a Turn the Harness started. */
  first: FirstMessage | null;
  /** The user's messages sent into it, in their order. */
  sentInto: ReadonlyArray<OwedMessage>;
}

/** The messages of a Turn, in the order they were sent. */
export const messagesOf = ({ first, sentInto }: StreamTurn): ReadonlyArray<OwedMessage> =>
  first === null ? sentInto : [first.owed, ...sentInto];

/** A message as it is handed over, with the Turn it is of. */
export interface HandedMessage {
  readonly turn: StreamTurn;
  readonly owed: OwedMessage;
}

interface GivenInput {
  readonly input: StreamInput;
  /** The message the input hands over; null for an input that hands over none. */
  readonly handed: HandedMessage | null;
}

/** A Harness Request as the user answered it, with the Turn that holds it. */
export interface AnsweredRequest {
  readonly answered: ItemWrite;
  readonly holder: StartedTurn;
}

/** An answer the Harness did not confirm yet. */
interface UnconfirmedAnswer extends AnsweredRequest {
  /** Whether it was handed to the Harness Adapter, which it is once at most. */
  offered: boolean;
}

/** A name handed to the stream (`NameConversation`) whose answer is waited for. */
export interface NameHanded {
  readonly attempt: number;
  /** When it is given up, in milliseconds on Effect's clock. */
  readonly until: number;
  /** Done with the Harness Adapter's answer, or with null once the stream has ended. */
  readonly answered: Deferred.Deferred<NameAnswer | null>;
}

/**
 * Where a stream is in its life: open; to end once no Turn runs on it, held or not; or ended,
 * once the Harness Adapter's stream has, after which it takes nothing more.
 */
type StreamPhase = "open" | "ending" | "ended";

/**
 * A Session's stream, as Sending holds it from the moment the message of the Turn that opens it
 * is saved, apart from the fiber that runs it. Its Turn, whether it is held and its phase change
 * only under the permit of `taking`, apart from the end of its Turn.
 */
export interface StreamState extends StreamTasks {
  /** Tells it from every other stream, also one of another run of the Host. */
  readonly id: string;
  readonly inputs: Queue.Queue<StreamInput>;
  /**
   * The Harness Adapter's own inputs, which it takes as it asks for them: a message is put here in
   * the step that saves its first mark.
   */
  readonly given: Queue.Queue<GivenInput>;
  /** Asks its Harness Adapter whether it takes the next Turn, set once the adapter opened it. */
  takesTurn: HarnessStream["takesTurn"] | undefined;
  /** The Turn that runs on it or ran on it last, which `giveTurn` alone replaces. */
  readonly turn: StreamTurn;
  /** Open while a Turn runs on it; the saving of its text waits at it while none does. */
  readonly turnRunning: Latch.Latch;
  /** Whether work runs on it that its end would kill, as its Harness Adapter says (`StreamHeld`). */
  held: boolean;
  phase: StreamPhase;
  /**
   * Whether it had ended before the Host began to stop: its Turn and Background Tasks then close as at
   * any stream's end, and none is left to the next start as cut by the Host.
   */
  endedBeforeTheHostStop: boolean;
  /**
   * Whether the user stopped a Turn on it (`Sending.stop`), which it then ends with, held or not:
   * its open Background Tasks close as interrupted as that Turn ends, or as the stream does.
   */
  stoppedByUser: boolean;
  /** The Harness Requests answered on it whose answer the Harness did not confirm yet. */
  readonly unconfirmed: Map<SessionItemId, UnconfirmedAnswer>;
  /**
   * The messages handed over on it that its Harness Adapter told nothing of yet, each with its
   * Turn, which can have ended since.
   */
  readonly unsettled: Map<SessionItemId, StreamTurn>;
  /** The messages that the stop of its Turn took back from `given`, each saved as never read. */
  takenBackAtTheStop: ReadonlyArray<HandedMessage>;
  /** Whether its Harness Adapter told that it ends, with a message the Harness never read. */
  endsUnread: boolean;
  /**
   * Whether it is only read to its end, after which a new stream takes its Turn (`takingTurnEnds`): it
   * is handed no message, and what the Harness still reports of a Turn is none of that Turn's.
   */
  draining: boolean;
  /** Completed when it is to end while no Turn runs on it. */
  readonly endNow: Deferred.Deferred<void>;
  /** When it last had work, in milliseconds on Effect's clock, as the idle sweep counts it. */
  lastWork: number;
  /** The name last handed to it, until it was answered or given up, or the stream has ended. */
  naming: NameHanded | null;
  /** How many names were handed to it, which numbers the next one's `attempt`. */
  namesHanded: number;
  /** `namesHanded` as its Turn started. */
  readonly namesHandedAtTurn: number;
  /**
   * A name the Harness wrote into a conversation DM Bench had not recorded yet, as one the Harness
   * went on in after it refused a resume, to be kept once that conversation is recorded.
   */
  namedAhead: { readonly conversationId: string; readonly name: string } | null;
}

/** The open Harness Request with that id that a Turn on the stream holds, with that Turn. */
export const openRequestOn = (
  { subagents, turn }: Pick<StreamState, "subagents" | "turn">,
  itemId: SessionItemId,
): { readonly open: ItemWrite; readonly holder: StartedTurn } | undefined => {
  const ofTasks = [...subagents.values()].map(({ holder }) => holder);
  for (const holder of [turn.started, ...ofTasks]) {
    const open = holder.openRequest(itemId);
    if (open !== undefined) {
      return { open, holder };
    }
  }
  return undefined;
};

export interface OpenStream extends StreamState {
  readonly fiber: Fiber.Fiber<void>;
}

/** Whether a Turn runs on the stream: one that has not ended and that the Host did not cut. */
export const turnRuns = ({ turn }: StreamState): boolean =>
  !turn.started.ended() && !turn.started.cutByHost();

export const turnTakesReports = (stream: StreamState): boolean =>
  turnRuns(stream) && !stream.draining;

/** Gives the stream its next Turn. Run under the permit of `taking`. */
export const giveTurn = (stream: StreamState, turn: StreamTurn): void => {
  const given = { turn, namesHandedAtTurn: stream.namesHanded } satisfies Partial<StreamState>;
  Object.assign(stream, given);
  stream.turnRunning.openUnsafe();
};

const messageOfContinuationOn = (stream: StreamState): "unhanded" | "handed" | null => {
  const { first, started } = stream.turn;
  if (first === null || first.origin._tag !== "Continuation" || !turnRuns(stream)) {
    return null;
  }
  return started.neverHanded(first.owed.message.id) ? "unhanded" : "handed";
};

export const isUnhandedContinuation = (stream: StreamState): boolean =>
  messageOfContinuationOn(stream) === "unhanded";

export const isHandedContinuation = (stream: StreamState): boolean =>
  messageOfContinuationOn(stream) === "handed";

export const tellOutcome = ({ first }: Pick<StreamTurn, "first">, outcome: TryOutcome): void => {
  if (first?.origin._tag === "Continuation") {
    Deferred.doneUnsafe(first.origin.outcome, Effect.succeed(outcome));
  }
};

export const tellOutcomeAtItsEnd = ({ first, started }: StreamTurn): void => {
  if (first?.origin._tag === "Continuation" && started.ended()) {
    tellOutcome({ first }, started.mayStartAgain() ? "neverRead" : "over");
  }
};

/** Whether the stream has nothing more to run. */
export const isOver = (stream: StreamState): boolean =>
  stream.turn.started.cutByHost() || (!turnRuns(stream) && stream.phase !== "open");

/**
 * Whether the stream may take the Session's next Turn, as its Harness Adapter is then asked: it is
 * not over and no Turn runs on it. Read under the permit of `taking`.
 */
export const openForNextTurn = (stream: StreamState): boolean =>
  !isOver(stream) && !turnRuns(stream);

/** An open stream with nothing on it but the Turn that opens it, before its fiber runs. */
export const newStream = Effect.fnUntraced(function* (turn: StreamTurn) {
  return {
    id: randomUUID(),
    inputs: yield* Queue.unbounded<StreamInput>(),
    given: yield* Queue.unbounded<GivenInput>(),
    takesTurn: undefined,
    turn,
    turnRunning: Latch.makeUnsafe(true),
    held: false,
    phase: "open",
    endedBeforeTheHostStop: false,
    stoppedByUser: false,
    tasks: new Map(),
    stopsAsked: new Set(),
    subagents: new Map(),
    parents: new Map(),
    unconfirmed: new Map(),
    unsettled: new Map(),
    takenBackAtTheStop: [],
    endsUnread: false,
    draining: false,
    endNow: yield* Deferred.make<void>(),
    lastWork: yield* Clock.currentTimeMillis,
    naming: null,
    namesHanded: 0,
    namesHandedAtTurn: 0,
    namedAhead: null,
  } satisfies StreamState;
});

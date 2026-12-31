import { Deferred, Effect, Option } from "effect";
import { randomUUID } from "node:crypto";

import type { SlotFilling } from "../harness-slot.ts";
import type { ConversationWrite, ItemWrite, QueueChange } from "../session-records/changes.ts";
import { ContinuationMessage, SessionItemId } from "../shapes.ts";
import type {
  NotSentReason,
  QueuedMessage,
  SessionId,
  SessionSettings,
  TurnId,
} from "../shapes.ts";
import { beginTurn, newTurn } from "./beginning.ts";
import type { TurnPlace } from "./beginning.ts";
import { oweHandOver } from "./hand-over.ts";
import type { ImageOfMessage } from "./images.ts";
import { oweForMessage } from "./making-titles.ts";
import { savedAndOwed, savedInTurn } from "./message.ts";
import type { Message } from "./message.ts";
import { owedMessage } from "./owed-message.ts";
import type { TryOutcome } from "./owed-message.ts";
import { refuseTaken } from "./refusals.ts";
import type { SendingState } from "./state.ts";
import type { StreamState } from "./stream-state.ts";
import { endUnhandedContinuation } from "./withdrawing.ts";

/** What a message that starts a Turn starts it with, as Sending checked it. */
export interface TurnToStart {
  readonly message: Message;
  readonly images: ReadonlyArray<ImageOfMessage>;
  readonly harness: SlotFilling;
  readonly folder: string;
  readonly setTo: SessionSettings;
  /** What its start changes of the Session's queue. */
  readonly queue: ReadonlyArray<QueueChange>;
  /** The question the message answers, closed with the answer and saved with the message. */
  readonly answers?: ItemWrite;
}

export const conversationToResume = Effect.fnUntraced(function* (
  { records }: SendingState,
  sessionId: SessionId,
  harness: SlotFilling["id"],
) {
  const resumable = Option.filter(
    yield* records.conversationOf(sessionId, harness),
    (kept) => kept.conversationId !== null,
  );
  return Option.getOrElse(resumable, (): ConversationWrite => ({
    id: randomUUID(),
    harness,
    conversationId: null,
    resumeAt: null,
  }));
});

/**
 * Saves the user's message as a new Turn's first Session Item with what follows from it owed: on
 * `onOpen`, the open stream that takes it, else on its own once the open stream ended. `keep` runs in
 * the save's transaction. Run under the permit of `taking`.
 */
export const startTurnFor = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: TurnToStart,
  onOpen: StreamState | undefined,
  keep: Effect.Effect<void>,
) {
  const { records } = state;
  const { answers, images, message, queue, setTo } = toStart;
  const { sessionId } = message;
  const conversation =
    onOpen?.turn.started.conversation() ??
    (yield* conversationToResume(state, sessionId, toStart.harness.id));
  const turn = yield* newTurn(conversation, setTo.permissionMode);
  const { owed, saved: userMessage } = savedAndOwed(message, images, turn.id);
  yield* records
    .save(
      sessionId,
      {
        conversations: [conversation],
        turns: [turn],
        items: answers === undefined ? [] : [answers],
        newItems: [userMessage],
        sentWith: setTo,
        queue,
      },
      {
        keep: (saved) =>
          Effect.andThen(keep, oweForMessage(state, sessionId, message.itemId)(saved)),
      },
    )
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
  yield* beginTurn(state, { ...toStart, sessionId }, onOpen, {
    owed,
    item: userMessage,
    turn,
    conversation,
    saved: "before",
    origin: { _tag: "User" },
    mayPrepareAnotherStream: true,
  });
});

/** A try to have the Harness go on with a cut Turn, once its Turn began. */
export interface BegunTry {
  readonly turn: TurnId;
  /** Done once the Harness Adapter has the message, or is not to get it. */
  readonly handOverSettled: Deferred.Deferred<void>;
  readonly outcome: Deferred.Deferred<TryOutcome>;
}

/** What DM Bench has the Harness go on with a cut Turn by. */
export interface ContinuationToStart extends TurnPlace {
  readonly setTo: SessionSettings;
  readonly conversation: ConversationWrite;
  readonly cut: TurnId;
  /** DM Bench's own message, as the Harness is handed it. */
  readonly text: string;
  readonly isLastTry: boolean;
  /** Run with what the start saves before the Turn itself is saved, with the Turn's id. */
  readonly keep: (turn: TurnId) => Effect.Effect<void>;
}

/**
 * Starts a Turn on a new stream with DM Bench's own message, which goes on with a cut one. Turn and
 * message are saved only as the message is handed over. Run under the permit of `taking`.
 */
export const startContinuation = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: ContinuationToStart,
) {
  const { conversation, cut, isLastTry, keep, sessionId, setTo, text } = toStart;
  const turn = { ...(yield* newTurn(conversation, setTo.permissionMode)), continues: cut };
  const id = SessionItemId.make(randomUUID());
  const begins = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(begins, Effect.void);
  const outcome = Deferred.makeUnsafe<TryOutcome>();
  const owed = owedMessage({ id, text, images: [] }, begins);
  yield* state.records.inOneStep(Effect.andThen(keep(turn.id), oweHandOver(state, sessionId, id)));
  yield* beginTurn(state, toStart, undefined, {
    owed,
    item: {
      id,
      rawId: null,
      turnId: turn.id,
      closing: null,
      subagent: null,
      content: new ContinuationMessage({ text }),
    },
    turn,
    conversation,
    saved: "withTheFirstMark",
    origin: { _tag: "Continuation", outcome },
    mayPrepareAnotherStream: !isLastTry,
  });
  return { turn: turn.id, handOverSettled: owed.left, outcome } satisfies BegunTry;
});

/**
 * Takes the Queued Message as a Turn that failed for `notSent`, handed to no Harness, which holds the
 * rest of the queue as any failed Turn does. Run under the permit of `taking`.
 */
export const failQueued = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  {
    harness,
    message,
    setTo,
  }: {
    readonly harness: SlotFilling;
    readonly message: QueuedMessage;
    readonly setTo: SessionSettings;
  },
  notSent: NotSentReason,
) {
  yield* endUnhandedContinuation(state, sessionId);
  const conversation = yield* conversationToResume(state, sessionId, harness.id);
  const turn = yield* newTurn(conversation, setTo.permissionMode);
  const { id: queuedAs, images, sentBy, text } = message;
  const itemId = SessionItemId.make(randomUUID());
  const saved = savedInTurn({ itemId, queuedAs, sentBy, text }, images, turn.id, {
    notSent: true,
  });
  yield* state.records
    .save(sessionId, {
      conversations: [conversation],
      turns: [
        {
          ...turn,
          end: {
            at: turn.startedAt,
            reason: "failed",
            message: null,
            stopReason: null,
            notSent,
          },
        },
      ],
      newItems: [{ ...saved, closing: "cancelled" }],
      sentWith: setTo,
      queue: [
        { _tag: "Taken", message: queuedAs },
        { _tag: "Held", byWaitingForTasks: null },
      ],
    })
    .pipe(Effect.orDie);
});

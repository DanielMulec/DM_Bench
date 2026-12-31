import { Effect, Option, Queue } from "effect";

import type { SlotFilling } from "../harness-slot.ts";
import type { KeepReceipt } from "../receipts.ts";
import type { ItemWrite } from "../session-records/changes.ts";
import type { WaitingMessage } from "../session-records/queue.ts";
import { QueuedMessageId, startsWithSlashCommand } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { handOverNext } from "./hand-over.ts";
import { storedOf } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { oweForMessage } from "./making-titles.ts";
import { savedAndOwed } from "./message.ts";
import type { Message, SentMessage } from "./message.ts";
import { nextTurnOf } from "./next-turn.ts";
import type { Asked } from "./next-turn.ts";
import { refuse, refuseHeldBack, refuseTaken, refuseToEndTasks } from "./refusals.ts";
import { settingsForTurn } from "./settings-change.ts";
import { startTurnFor } from "./starting.ts";
import { sessionHere } from "./state.ts";
import { isUnhandedContinuation } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

/**
 * Whether a Turn of the Session is open that a message of the user's meets: a continuation whose
 * message was handed to no Harness gives way to it.
 */
export const turnIsOpen = (state: SendingState, sessionId: SessionId): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const stream = state.streams.get(sessionId);
    return stream !== undefined && isUnhandedContinuation(stream)
      ? Effect.succeed(false)
      : Effect.map(state.records.openTurnOf(sessionId), Option.isSome);
  });

const checkMessage = Effect.fnUntraced(function* (state: SendingState, message: SentMessage) {
  const { records, settings, slot } = state;
  if (Option.isNone(slot)) {
    return yield* refuse(
      "noHarness",
      "No Harness Adapter is registered, so no Harness can take a message.",
    );
  }
  const found = yield* sessionHere(state, message.sessionId);
  if (Option.isNone(found)) {
    return yield* refuse("sessionNotFound", "The Host has no such Session.");
  }
  yield* refuseHeldBack(
    message.text,
    (yield* settings.declarations(message.sessionId)).slashCommands,
  );
  return {
    harness: slot.value,
    folder: found.value.folder,
    requestOpen: Option.isSome(yield* records.openRequestOf(message.sessionId)),
    turnOpen: yield* turnIsOpen(state, message.sessionId),
  };
});

/** Whether a running Turn cannot take the message, whichever it is: it starts one of its own. */
export const startsItsOwnTurn = ({ adapter }: SlotFilling, text: string): boolean =>
  startsWithSlashCommand(text) || !adapter.capabilities.includes("messageWhileTurnRuns");

export const isBeingStopped = (state: SendingState, sessionId: SessionId): boolean =>
  state.streams.get(sessionId)?.turn.stopping === true;

const waitsForTheTurnsEnd = (
  state: SendingState,
  harness: SlotFilling,
  { queue = false, sessionId, text }: SentMessage,
): boolean => queue || startsItsOwnTurn(harness, text) || isBeingStopped(state, sessionId);

/** The answer of a question that goes as a Queued Message, saved with that message. */
interface QueuedAnswer {
  /** The question, closed with its answer. */
  readonly question: ItemWrite;
  /** `AddedLast.skipsHold` of its message. */
  readonly skipsHold: boolean;
}

/** Queues the message behind those that wait and, unless it is an answer, releases a held queue. */
export const queueMessage = Effect.fnUntraced(function* (
  state: SendingState,
  { itemId, sentBy, sessionId, text }: Message,
  named: ReadonlyArray<ImageOfMessage>,
  keep: KeepReceipt<undefined>,
  answer?: QueuedAnswer,
) {
  const { picks, plan } = (yield* settingsForTurn(state, sessionId)).settings;
  const id = QueuedMessageId.make(itemId);
  const message = { id, text, images: storedOf(named), sentBy, picks, plan };
  yield* state.records
    .save(
      sessionId,
      answer === undefined
        ? { queue: [{ _tag: "Released" }, { _tag: "AddedLast", message }] }
        : {
            items: [answer.question],
            queue: [{ _tag: "AddedLast", message, skipsHold: answer.skipsHold }],
          },
      { keep: () => keep(undefined) },
    )
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
});

/**
 * Saves a message into the running Turn, with its hand-over owed: one just sent, or one that `waited`
 * in the queue, which it leaves with what it was sent with kept. The question it `answers` is saved
 * with it, closed with its answer. Run under the permit of `taking`.
 */
export const sendIntoRunningTurn = Effect.fnUntraced(function* (
  state: SendingState,
  message: Message,
  named: ReadonlyArray<ImageOfMessage>,
  keep: Effect.Effect<void>,
  { answers, waited }: { readonly answers?: ItemWrite; readonly waited?: WaitingMessage } = {},
) {
  const { records, streams } = state;
  const stream = streams.get(message.sessionId);
  if (stream === undefined) {
    return { _tag: "turnEnded" } as const;
  }
  const last = stream.turn;
  const { settings: setTo, revision } = yield* settingsForTurn(state, message.sessionId);
  const { owed, saved } = savedAndOwed(message, named, last.started.id);
  const taking = yield* last.started
    .saveMessage(saved, setTo.permissionMode, {
      items: answers === undefined ? [] : [answers],
      sentWith: waited ?? setTo,
      queue: waited === undefined ? [] : [{ _tag: "Taken", message: waited.message.id }],
      keep: (asSaved) =>
        Effect.andThen(keep, oweForMessage(state, message.sessionId, message.itemId)(asSaved)),
    })
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
  if (taking._tag === "permissionModeChanged") {
    const recordChange = yield* records.newestChangeOf(message.sessionId);
    return yield* refuse(
      "permissionModeChanged",
      `The Session's Permission Mode is ${setTo.permissionMode} and its running Turn runs in ${last.started.permissionMode() ?? "a mode not known yet"}; a message can be sent into the Turn once the modes are the same, or after the Turn has ended.`,
      {
        _tag: "TurnInAnotherMode",
        turnId: last.started.id,
        settingsRevision: revision,
        recordChange,
      },
    );
  }
  if (taking._tag === "saved") {
    last.sentInto = [...last.sentInto, owed];
    yield* Queue.offer(stream.inputs, {
      _tag: "SendMessage",
      intoTurn: last.identity,
      message: owed.message,
    });
    yield* handOverNext(state, message.sessionId, owed);
  }
  return taking;
});

/**
 * Takes a sent message: into the running Turn, as a Queued Message, or as the start of a Turn, ahead
 * of what waits in a held queue, which the start releases, and never of what waits in another. It answers what the open stream is to be
 * asked before, if anything. Run under the permit of `taking`.
 */
export const takeSent = Effect.fnUntraced(function* (
  state: SendingState,
  message: SentMessage,
  named: ReadonlyArray<ImageOfMessage>,
  asked: Asked | undefined,
  keep: KeepReceipt<undefined>,
) {
  if (state.hostStops) {
    return yield* refuse("hostStopping", "The Host is stopping; it takes no message.");
  }
  const { folder, harness, requestOpen, turnOpen } = yield* checkMessage(state, message);
  if (requestOpen || (turnOpen && waitsForTheTurnsEnd(state, harness, message))) {
    yield* queueMessage(state, message, named, keep);
    return undefined;
  }
  const taking = turnOpen
    ? (yield* sendIntoRunningTurn(state, message, named, keep(undefined)))._tag
    : "turnEnded";
  if (taking === "saved") {
    return undefined;
  }
  // Orca queues a message behind one that is free to go, as where the Turn ended while this one's
  // images were read (#103).
  const oneIsFreeToGo = Option.isSome(yield* state.records.nextQueued(message.sessionId));
  if (taking === "requestOpen" || oneIsFreeToGo) {
    yield* queueMessage(state, message, named, keep);
    return undefined;
  }
  const setTo = (yield* settingsForTurn(state, message.sessionId)).settings;
  const next = yield* nextTurnOf(state, message.sessionId, setTo, asked);
  if (next._tag === "ask") {
    return next.toAsk;
  }
  // A message that would end a stream while a Background Task runs on it is refused, as in T3 Code
  // (#93).
  if (next._tag === "wouldEndTasks") {
    return yield* refuseToEndTasks(next.tasks);
  }
  yield* startTurnFor(
    state,
    { message, images: named, harness, folder, setTo, queue: [{ _tag: "Released" }] },
    next._tag === "take" ? next.stream : undefined,
    keep(undefined),
  );
  return undefined;
});

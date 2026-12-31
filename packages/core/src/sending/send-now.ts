import { Effect, Option, Result } from "effect";

import type { SlotFilling } from "../harness-slot.ts";
import type { KeepReceipt } from "../receipts.ts";
import type { WaitingMessage } from "../session-records/queue.ts";
import type {
  NotSentReason,
  SendNowOutcome,
  SendRefusal,
  SendRefused,
  SessionItemId,
} from "../shapes.ts";
import { isBeingStopped, sendIntoRunningTurn, startsItsOwnTurn, turnIsOpen } from "./admission.ts";
import { sendNowRequest } from "./client-requests.ts";
import type { QueuedMessageRequest } from "./client-requests.ts";
import { readImagesOfMessage } from "./images.ts";
import type { Message } from "./message.ts";
import { askTheStream, nextTurnOf } from "./next-turn.ts";
import type { Asked, ToAsk } from "./next-turn.ts";
import { asSessionItem, imagesOrWhyNotSent, whyNotWaiting } from "./queue.ts";
import type { ImagesRead } from "./queue.ts";
import { refuse, refuseSessionGone, refuseToEndTasks } from "./refusals.ts";
import { inStepsUnderItsId } from "./send-lane.ts";
import { settingsForQueued } from "./settings-change.ts";
import { startTurnFor } from "./starting.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

export interface SendNow extends QueuedMessageRequest {
  readonly answered: Message["answered"];
}

/** What has to come before the message can be sent; nothing is changed until then. */
type SendNowPrerequisite = "declarationsFirst" | { readonly _tag: "ask"; readonly toAsk: ToAsk };

const refusalFor = (why: NotSentReason): SendRefusal => {
  switch (why._tag) {
    case "HeldBack":
      return "commandHeldBack";
    case "ImagesNotRead":
      return why.refusal;
    case "ModeNotRunnable":
      return "modeNotRunnable";
    case "OptionNotDeclared":
    case "PlanNotDeclared":
      return "notRunnable";
  }
};

interface PreparedQueuedSend {
  readonly asked: SendNow;
  readonly harness: SlotFilling;
  readonly folder: string;
  readonly waiting: WaitingMessage;
  readonly item: Message;
  readonly read: ImagesRead;
}

const refuseUntilAnswered = (itemId: SessionItemId) =>
  refuse("requestOpen", "A Harness Request of the Session waits for its answer.", {
    _tag: "OpenRequest",
    itemId,
  });

const noRequestIsOpen = ({ records }: SendingState, { sessionId }: SendNow) =>
  Effect.flatMap(
    records.openRequestOf(sessionId),
    Option.match({ onNone: () => Effect.succeed(true), onSome: refuseUntilAnswered }),
  );

// T3 Code moves a command to the front, also while the Turn is being stopped, and refuses any other
// message then, which the Harness would never get (#104).
const sendIntoTheTurnOrToTheFront = Effect.fnUntraced(function* (
  state: SendingState,
  { asked, harness, item, read, waiting }: PreparedQueuedSend,
  keep: KeepReceipt<SendNowOutcome>,
): Effect.fn.Return<SendNowOutcome | "turnEnded", SendRefused> {
  const { messageId, sessionId } = asked;
  if (startsItsOwnTurn(harness, item.text)) {
    yield* state.records
      .save(
        sessionId,
        { queue: [{ _tag: "Moved", message: messageId, to: "front" }] },
        { admits: noRequestIsOpen(state, asked), keep: () => keep("waitsInFront") },
      )
      .pipe(Effect.catchTag("ItemIdTaken", Effect.die));
    return "waitsInFront";
  }
  if (isBeingStopped(state, sessionId)) {
    return yield* refuse("turnStopping", "The running Turn is being stopped; it takes no message.");
  }
  const images = yield* Effect.fromResult(read).pipe(
    Effect.catchTag("ImagesRefused", ({ message, reason }) => refuse(reason, message)),
  );
  const taking = yield* sendIntoRunningTurn(state, item, images, keep("sent"), {
    waited: waiting,
  });
  switch (taking._tag) {
    case "saved":
      return "sent";
    case "requestOpen":
      return yield* refuseUntilAnswered(taking.request);
    case "turnEnded":
      return "turnEnded";
  }
});

const startOrSayWhatFirst = Effect.fnUntraced(function* (
  state: SendingState,
  { asked: { messageId, sessionId }, folder, harness, item, read, waiting }: PreparedQueuedSend,
  streamAsked: Asked | undefined,
  keep: KeepReceipt<SendNowOutcome>,
): Effect.fn.Return<SendNowOutcome | SendNowPrerequisite, SendRefused> {
  const settings = yield* settingsForQueued(state, sessionId, waiting);
  if (Option.isNone(settings)) {
    return yield* refuseSessionGone;
  }
  const { declarations, setTo } = settings.value;
  const images = imagesOrWhyNotSent(waiting.message, setTo, declarations, read);
  if (Result.isFailure(images)) {
    return yield* refuse(refusalFor(images.failure.reason), images.failure.detail);
  }
  const next = yield* nextTurnOf(state, sessionId, setTo, streamAsked);
  if (next._tag === "ask") {
    return next;
  }
  // Orca refuses it with this reason; T3 Code holds the queue for it (#104).
  if (next._tag === "wouldEndTasks") {
    return yield* refuseToEndTasks(next.tasks);
  }
  yield* startTurnFor(
    state,
    {
      message: item,
      images: images.success,
      harness,
      folder,
      setTo,
      queue: [{ _tag: "Taken", message: messageId }, { _tag: "Released" }],
    },
    next._tag === "take" ? next.stream : undefined,
    keep("sent"),
  );
  return "sent";
});

const sendOrSayWhatFirst = Effect.fnUntraced(function* (
  state: SendingState,
  asked: SendNow,
  read: ImagesRead,
  known: { readonly streamAsked: Asked | undefined; readonly declared: boolean },
  keep: KeepReceipt<SendNowOutcome>,
): Effect.fn.Return<SendNowOutcome | SendNowPrerequisite, SendRefused> {
  const { records, slot } = state;
  const { messageId, sessionId } = asked;
  if (state.hostStops) {
    return yield* refuse("hostStopping", "The Host is stopping; it takes no message.");
  }
  const here = yield* sessionHere(state, sessionId);
  if (Option.isNone(here)) {
    return yield* refuseSessionGone;
  }
  const waiting = yield* records.queuedMessage(sessionId, messageId);
  if (Option.isNone(waiting)) {
    const outcome = yield* whyNotWaiting(state, asked);
    yield* keep(outcome);
    return outcome;
  }
  if (Option.isNone(slot)) {
    return yield* refuse("noHarness", "No Harness Adapter is registered to take the message.");
  }
  yield* noRequestIsOpen(state, asked);
  const prepared: PreparedQueuedSend = {
    asked,
    harness: slot.value,
    folder: here.value.folder,
    waiting: waiting.value,
    item: asSessionItem(sessionId, waiting.value.message, asked.answered),
    read,
  };
  if (yield* turnIsOpen(state, sessionId)) {
    const outcome = yield* sendIntoTheTurnOrToTheFront(state, prepared, keep);
    if (outcome !== "turnEnded") {
      return outcome;
    }
  }
  return known.declared
    ? yield* startOrSayWhatFirst(state, prepared, known.streamAsked, keep)
    : "declarationsFirst";
});

const sendInTheLane = Effect.fnUntraced(function* (
  state: SendingState,
  asked: SendNow,
  declared: boolean,
) {
  const { images, receipts, records, slot, taking } = state;
  const waiting = yield* records.queuedMessage(asked.sessionId, asked.messageId);
  const named = Option.match(waiting, {
    onNone: () => [],
    onSome: ({ message }) => message.images.map(({ id }) => id),
  });
  let streamAsked: Asked | undefined;
  for (;;) {
    const read: ImagesRead = yield* Effect.result(
      Option.match(slot, {
        onNone: () => Effect.succeed([]),
        onSome: ({ adapter }) => readImagesOfMessage(images, adapter, named),
      }),
    );
    const step: SendNowOutcome | SendNowPrerequisite = yield* receipts.once(
      sendNowRequest(asked),
      (keep) =>
        taking.withPermit(
          Effect.uninterruptible(
            sendOrSayWhatFirst(state, asked, read, { streamAsked, declared }, keep),
          ),
        ),
    );
    if (typeof step === "string") {
      return step;
    }
    streamAsked = yield* askTheStream(state, step.toAsk);
  }
});

/**
 * Sends a Queued Message now as `Sending.sendQueuedNow` promises. The wait for what the Harness
 * declares, which only the start of a Turn needs, is outside the Session's send lane.
 */
export const sendQueuedNow = (state: SendingState, asked: SendNow) => {
  const untilDeclared = Effect.flatMap(
    sessionHere(state, asked.sessionId),
    Option.match({
      onNone: () => Effect.void,
      onSome: ({ folder }) => state.settings.ensureDeclarations(folder),
    }),
  );
  const send = Effect.gen(function* () {
    let startsATurn = !(yield* turnIsOpen(state, asked.sessionId));
    for (;;) {
      if (startsATurn) {
        yield* untilDeclared;
      }
      const step = yield* state.inSendLane(
        asked.sessionId,
        sendInTheLane(state, asked, startsATurn),
      );
      if (step !== "declarationsFirst") {
        return step;
      }
      startsATurn = true;
    }
  });
  return inStepsUnderItsId(state.receipts, sendNowRequest(asked), send);
};

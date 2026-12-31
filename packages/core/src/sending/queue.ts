import { Deferred, Effect, Option, Result } from "effect";
import { randomUUID } from "node:crypto";

import type { WaitingMessage } from "../session-records/queue.ts";
import type { SavedChange } from "../session-records.ts";
import type { Declarations } from "../settings/declarations.ts";
import { HeldBack, heldBackCommandOf, ImagesNotRead, SessionItemId } from "../shapes.ts";
import type { QueuedMessage, SessionId, SessionSettings } from "../shapes.ts";
import { turnIsOpen } from "./admission.ts";
import type { QueuedMessageRequest } from "./client-requests.ts";
import { readImagesOfMessage } from "./images.ts";
import type { ImageOfMessage, ImagesRefused } from "./images.ts";
import { waitsForTheUser } from "./left-questions.ts";
import type { Message } from "./message.ts";
import { askTheStream, nextTurnOf } from "./next-turn.ts";
import type { Asked, ToAsk } from "./next-turn.ts";
import { settingsForQueued, whyNotRunnable } from "./settings-change.ts";
import type { NotSentWithDetail } from "./settings-change.ts";
import { failQueued, startTurnFor } from "./starting.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

/**
 * Whether the next Queued Message may be free to go after the change: a Turn ended, a Harness Request
 * closed or the queue changed. Whether it is, `takeNextQueued` checks.
 */
export const mayFreeTheNext = ({ change }: SavedChange): boolean =>
  change.queue !== null ||
  change.turns.some((turn) => turn.end !== null) ||
  change.items.some((item) => item.content._tag === "HarnessRequest" && item.closing !== null);

// Orca holds its queue while a request waits for the user, and both apps wait for a running turn;
// open background work holds none back (#103). T3 Code sends an answer that was queued although
// another question a restart left open waits (#109).
const freeToGo = Effect.fnUntraced(function* (state: SendingState, sessionId: SessionId) {
  const { records } = state;
  if (state.hostStops || (yield* turnIsOpen(state, sessionId))) {
    return Option.none<WaitingMessage>();
  }
  const { recoveredQuestions, theHarnessWaits } = yield* waitsForTheUser(state, sessionId);
  return theHarnessWaits
    ? Option.none<WaitingMessage>()
    : yield* records.nextQueued(sessionId, { ordinaryOnesWait: recoveredQuestions.length > 0 });
});

/** Why the message, which waits no more, does not: it was sent, or it was removed. */
export const whyNotWaiting = (
  { records }: SendingState,
  { messageId, sessionId }: QueuedMessageRequest,
) =>
  Effect.map(records.queuedWasSent(sessionId, messageId), (wasSent) =>
    wasSent ? ("alreadySent" as const) : ("notQueued" as const),
  );

export type ImagesRead = Result.Result<ReadonlyArray<ImageOfMessage>, ImagesRefused>;

/** The images a Queued Message is handed over with, or why no Harness can be handed it. */
export const imagesOrWhyNotSent = (
  { text }: QueuedMessage,
  setTo: SessionSettings,
  now: Declarations,
  read: ImagesRead,
): Result.Result<ReadonlyArray<ImageOfMessage>, NotSentWithDetail> => {
  const command = heldBackCommandOf(text, now.slashCommands);
  if (command !== null) {
    return Result.fail({
      reason: new HeldBack({ command }),
      detail: `DM Bench holds /${command} back.`,
    });
  }
  const why = whyNotRunnable(setTo, now);
  return why === undefined
    ? Result.mapError(read, ({ message, reason }) => ({
        reason: new ImagesNotRead({ refusal: reason }),
        detail: message,
      }))
    : Result.fail(why);
};

/** The Queued Message as it is taken, under a new id of the Host's. */
export const asSessionItem = (
  sessionId: SessionId,
  { id, images, sentBy, text }: QueuedMessage,
  answered: Message["answered"],
): Message => ({
  sessionId,
  itemId: SessionItemId.make(randomUUID()),
  text,
  images: images.map((image) => image.id),
  sentBy,
  queuedAs: id,
  answered,
});

const startNextOrSayWhatToAsk = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  { message: { id } }: WaitingMessage,
  read: ImagesRead,
  asked: Asked | undefined,
): Effect.fn.Return<ToAsk | undefined> {
  const now = yield* freeToGo(state, sessionId);
  const here = yield* sessionHere(state, sessionId);
  if (Option.isNone(now) || now.value.message.id !== id) {
    return undefined;
  }
  const settings = yield* settingsForQueued(state, sessionId, now.value);
  if (Option.isNone(state.slot) || Option.isNone(here) || Option.isNone(settings)) {
    return undefined;
  }
  const harness = state.slot.value;
  const { message } = now.value;
  const { declarations, setTo } = settings.value;
  const handed = imagesOrWhyNotSent(message, setTo, declarations, read);
  if (Result.isFailure(handed)) {
    const { detail, reason } = handed.failure;
    yield* Effect.logWarning("A Queued Message was handed to no Harness.", detail);
    yield* failQueued(state, sessionId, { harness, message, setTo }, reason);
    return undefined;
  }
  const next = yield* nextTurnOf(state, sessionId, setTo, asked);
  if (next._tag === "ask") {
    return next.toAsk;
  }
  // T3 Code holds the queue here, so that no message queued long ago ends a dev server (#103).
  if (next._tag === "wouldEndTasks") {
    yield* state.records
      .save(sessionId, { queue: [{ _tag: "Held", byWaitingForTasks: id }] })
      .pipe(Effect.orDie);
    return undefined;
  }
  const answered = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(answered, Effect.void);
  yield* startTurnFor(
    state,
    {
      message: asSessionItem(sessionId, message, answered),
      images: handed.success,
      harness,
      folder: here.value.folder,
      setTo,
      queue: [{ _tag: "Taken", message: id }],
    },
    next._tag === "take" ? next.stream : undefined,
    Effect.void,
  ).pipe(Effect.orDie);
  return undefined;
});

const takeOrSayFolderToCheck = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  checkedFolder: string | undefined,
) {
  const next = yield* freeToGo(state, sessionId);
  const here = yield* sessionHere(state, sessionId);
  if (Option.isNone(next) || Option.isNone(here) || Option.isNone(state.slot)) {
    return undefined;
  }
  const { folder } = here.value;
  if (folder !== checkedFolder) {
    return folder;
  }
  const { adapter } = state.slot.value;
  const images = next.value.message.images.map(({ id }) => id);
  let asked: Asked | undefined;
  for (;;) {
    const read = yield* Effect.result(readImagesOfMessage(state.images, adapter, images));
    const toAsk: ToAsk | undefined = yield* state.taking.withPermit(
      Effect.uninterruptible(startNextOrSayWhatToAsk(state, sessionId, next.value, read, asked)),
    );
    if (toAsk === undefined) {
      return undefined;
    }
    asked = yield* askTheStream(state, toAsk);
  }
});

/**
 * Starts a Turn with the next Queued Message unless a Turn runs or the Harness waits on a request; past a
 * hold or a question a restart left open, only with one that skips the hold. A look runs in the send lane;
 * the wait for what the Harness declares does not, so that a message sent meanwhile is taken (#103).
 */
export const takeNextQueued = Effect.fn("Sending.takeNextQueued")(function* (
  state: SendingState,
  sessionId: SessionId,
) {
  let checkedFolder: string | undefined;
  for (;;) {
    const folderToCheck: string | undefined = yield* state.inSendLane(
      sessionId,
      takeOrSayFolderToCheck(state, sessionId, checkedFolder),
    );
    if (folderToCheck === undefined) {
      return;
    }
    yield* state.settings.ensureDeclarations(folderToCheck);
    checkedFolder = folderToCheck;
  }
});

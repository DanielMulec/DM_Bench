import { Deferred, Effect, Option, Result } from "effect";
import { randomUUID } from "node:crypto";

import type { NextQueued } from "../session-records/queue.ts";
import type { SavedChange } from "../session-records.ts";
import { SessionItemId } from "../shapes.ts";
import type { QueuedMessage, SendRefused, SessionId, SessionSettings } from "../shapes.ts";
import { readImagesOfMessage } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { askTheStream, nextTurnOf } from "./next-turn.ts";
import type { Asked, ToAsk } from "./next-turn.ts";
import { refuseHeldBack } from "./refusals.ts";
import { settingsForQueued, whyNotRunnable } from "./settings-change.ts";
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
// open background work holds none back (#103).
const freeToGo = Effect.fnUntraced(function* (state: SendingState, sessionId: SessionId) {
  const free =
    !state.hostStops &&
    Option.isNone(yield* state.records.openTurnOf(sessionId)) &&
    Option.isNone(yield* state.records.openRequestOf(sessionId));
  return free ? yield* state.records.nextQueued(sessionId) : Option.none<NextQueued>();
});

type ImagesRead = Result.Result<ReadonlyArray<ImageOfMessage>, SendRefused>;

const imagesUnlessRefused = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  { text }: QueuedMessage,
  setTo: SessionSettings,
  read: ImagesRead,
): Effect.fn.Return<Result.Result<ReadonlyArray<ImageOfMessage>, string>> {
  const now = yield* state.settings.declarations(sessionId);
  const heldBack = yield* Effect.result(refuseHeldBack(text, now.slashCommands));
  if (Result.isFailure(heldBack)) {
    return Result.fail(heldBack.failure.message);
  }
  const why = whyNotRunnable(setTo, now);
  return why === undefined ? Result.mapError(read, ({ message }) => message) : Result.fail(why);
});

const startNextOrSayWhatToAsk = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  { message: { id } }: NextQueued,
  read: ImagesRead,
  asked: Asked | undefined,
): Effect.fn.Return<ToAsk | undefined> {
  const now = yield* freeToGo(state, sessionId);
  const here = yield* sessionHere(state, sessionId);
  if (Option.isNone(now) || now.value.message.id !== id) {
    return undefined;
  }
  const setTo = yield* settingsForQueued(state, sessionId, now.value);
  if (Option.isNone(state.slot) || Option.isNone(here) || Option.isNone(setTo)) {
    return undefined;
  }
  const harness = state.slot.value;
  const { message } = now.value;
  const handed = yield* imagesUnlessRefused(state, sessionId, message, setTo.value, read);
  if (Result.isFailure(handed)) {
    yield* failQueued(
      state,
      sessionId,
      { harness, message, setTo: setTo.value },
      `The queued message was not sent to the Harness. ${handed.failure}`,
    );
    return undefined;
  }
  const next = yield* nextTurnOf(state, sessionId, setTo.value, asked);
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
  const { images, sentBy, text } = message;
  const answered = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(answered, Effect.void);
  yield* startTurnFor(
    state,
    {
      message: {
        sessionId,
        itemId: SessionItemId.make(randomUUID()),
        text,
        images: images.map((image) => image.id),
        sentBy,
        queuedAs: id,
        answered,
      },
      images: handed.success,
      harness,
      folder: here.value.folder,
      setTo: setTo.value,
      queue: { _tag: "Taken", message: id },
    },
    next._tag === "take" ? next.stream : undefined,
    Effect.void,
  ).pipe(Effect.orDie);
  return undefined;
});

/**
 * Takes the Session's next Queued Message as the start of a Turn, unless the queue is held, a Turn
 * runs or a Harness Request is open. Run after the messages sent to the Session before.
 */
export const takeNextQueued = Effect.fn("Sending.takeNextQueued")(function* (
  state: SendingState,
  sessionId: SessionId,
) {
  const next = yield* freeToGo(state, sessionId);
  if (Option.isNone(next) || Option.isNone(state.slot)) {
    return;
  }
  const read = yield* Effect.result(
    readImagesOfMessage(
      state.images,
      state.slot.value.adapter,
      next.value.message.images.map(({ id }) => id),
    ),
  );
  let asked: Asked | undefined;
  for (;;) {
    const toAsk: ToAsk | undefined = yield* state.taking.withPermit(
      Effect.uninterruptible(startNextOrSayWhatToAsk(state, sessionId, next.value, read, asked)),
    );
    if (toAsk === undefined) {
      return;
    }
    asked = yield* askTheStream(state, toAsk);
  }
});

import { Effect, Option, Result } from "effect";

import type { ClientRequest, KeepReceipt } from "../receipts.ts";
import type { QueueChange } from "../session-records/changes.ts";
import { SessionNotFound } from "../shapes.ts";
import type { QueueChangeOutcome, SendRefused } from "../shapes.ts";
import {
  queueEditRequest,
  queueMoveRequest,
  queueRemovalRequest,
  queueResumeRequest,
} from "./client-requests.ts";
import type {
  QueuedEdit,
  QueuedMessageRequest,
  QueuedMove,
  SessionRequest,
} from "./client-requests.ts";
import { ImagesRefused, readImagesOfMessage, storedOf } from "./images.ts";
import { whyNotWaiting } from "./queue.ts";
import type { ImagesRead } from "./queue.ts";
import { refuse, refuseHeldBack, refuseSessionGone } from "./refusals.ts";
import { inStepsUnderItsId } from "./send-lane.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

const changeIfItWaits = Effect.fnUntraced(function* <E>(
  state: SendingState,
  asked: QueuedMessageRequest,
  toChange: Effect.Effect<QueueChange, E>,
  keep: KeepReceipt<QueueChangeOutcome>,
): Effect.fn.Return<QueueChangeOutcome, E> {
  const { messageId, sessionId } = asked;
  if (Option.isNone(yield* state.records.queuedMessage(sessionId, messageId))) {
    const outcome = yield* whyNotWaiting(state, asked);
    yield* keep(outcome);
    return outcome;
  }
  const change = yield* toChange;
  yield* state.records
    .save(sessionId, { queue: [change] }, { keep: () => keep("changed") })
    .pipe(Effect.orDie);
  return "changed";
});

const onceInALivingSession = <A>(
  state: SendingState,
  { sessionId }: SessionRequest,
  request: ClientRequest<A, SessionNotFound>,
  carryOut: (keep: KeepReceipt<A>) => Effect.Effect<A>,
) =>
  state.inSendLane(
    sessionId,
    state.receipts.once(request, (keep) =>
      state.taking.withPermit(
        Effect.uninterruptible(
          Effect.flatMap(sessionHere(state, sessionId), (here) =>
            Option.isNone(here) ? new SessionNotFound({ sessionId }) : carryOut(keep),
          ),
        ),
      ),
    ),
  );

const changeQueued = (
  state: SendingState,
  asked: QueuedMessageRequest,
  request: ClientRequest<QueueChangeOutcome, SessionNotFound>,
  change: QueueChange,
) =>
  onceInALivingSession(state, asked, request, (keep) =>
    changeIfItWaits(state, asked, Effect.succeed(change), keep),
  );

export const removeQueued = (state: SendingState, asked: QueuedMessageRequest) =>
  changeQueued(state, asked, queueRemovalRequest(asked), {
    _tag: "Removed",
    message: asked.messageId,
  });

export const moveQueued = (state: SendingState, asked: QueuedMove) =>
  changeQueued(state, asked, queueMoveRequest(asked), {
    _tag: "Moved",
    message: asked.messageId,
    to: asked.move,
  });

export const resumeQueue = (state: SendingState, asked: SessionRequest) =>
  onceInALivingSession(state, asked, queueResumeRequest(asked), (keep) =>
    state.records
      .save(asked.sessionId, { queue: [{ _tag: "Released" }] }, { keep: () => keep() })
      .pipe(Effect.asVoid, Effect.orDie),
  );

const checkedEdit = Effect.fnUntraced(function* (
  state: SendingState,
  { images, messageId, sessionId, text }: QueuedEdit,
  read: ImagesRead,
): Effect.fn.Return<QueueChange, SendRefused> {
  if (text.trim() === "" && images.length === 0) {
    return yield* refuse("messageEmpty", "A Queued Message keeps a text or an image.");
  }
  if (Option.isNone(state.slot)) {
    return yield* refuse("noHarness", "No Harness Adapter is registered to take the message.");
  }
  yield* refuseHeldBack(text, (yield* state.settings.declarations(sessionId)).slashCommands);
  const named = yield* Effect.fromResult(read).pipe(
    Effect.catchTag("ImagesRefused", ({ message, reason }) => refuse(reason, message)),
  );
  return { _tag: "Edited", message: messageId, text, images: storedOf(named) };
});

const imageGone: ImagesRead = Result.fail(
  new ImagesRefused({
    reason: "imageNotFound",
    message: "The Host no longer has an image of the message.",
  }),
);

/**
 * Edits a Queued Message as `Sending.editQueued` promises, its images checked and kept until it is
 * saved, as those of a sent message are.
 */
export const editQueued = (state: SendingState, edit: QueuedEdit) => {
  const { images, receipts, slot, taking } = state;
  const request = queueEditRequest(edit);
  const save = (read: ImagesRead, keep: KeepReceipt<QueueChangeOutcome>) =>
    taking.withPermit(
      Effect.uninterruptible(
        Effect.flatMap(sessionHere(state, edit.sessionId), (here) =>
          Option.isNone(here)
            ? refuseSessionGone
            : changeIfItWaits(state, edit, checkedEdit(state, edit, read), keep),
        ),
      ),
    );
  const readThenSave = Effect.gen(function* () {
    const read: ImagesRead = yield* Effect.result(
      Option.match(slot, {
        onNone: () => Effect.succeed([]),
        onSome: ({ adapter }) => readImagesOfMessage(images, adapter, edit.images),
      }),
    );
    const ids = Result.isSuccess(read) ? storedOf(read.success).map(({ id }) => id) : [];
    return yield* receipts.once(request, (keep) =>
      Effect.flatMap(
        images.keeping(ids, save(read, keep)),
        Option.match({ onNone: () => save(imageGone, keep), onSome: Effect.succeed }),
      ),
    );
  });
  return inStepsUnderItsId(receipts, request, state.inSendLane(edit.sessionId, readThenSave));
};

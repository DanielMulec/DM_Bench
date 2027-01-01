import { askAgainOnceBack, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, HostClient } from "@dm-bench/core/client";
import { ClientRequestId } from "@dm-bench/core/shapes";
import type { QueuedMessageId, QueueChangeOutcome, QueueMove } from "@dm-bench/core/shapes";
import { Effect, Option, Result, Stream, SubscriptionRef } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { heldRecordOf } from "./held-record.ts";
import type { RecordAtom } from "./held-record.ts";
import { makeQueueClaims } from "./queue-claims.ts";
import { makeQueueEdits } from "./queue-edits.ts";
import {
  itemItWasSentAs,
  notChangedOf,
  waitsIn,
  whyNotWaiting,
  withSomeAlreadySent,
} from "./queue-outcomes.ts";
import type { QueueNotChanged } from "./queue-outcomes.ts";
import { notReached, notSentOf } from "./sending.ts";
import type { NotSent } from "./sending.ts";
import { openTurnOf, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";
import type { WrittenMessage } from "./written-message.ts";

const removalsAtOnce = 8;

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const newRequestId = () => ClientRequestId.make(globalThis.crypto.randomUUID());

interface LostRemoval {
  readonly id: QueuedMessageId;
  /** The Session Record held as the answer was lost; any other one after it tells the outcome. */
  readonly heldThen: HeldRecord | undefined;
}

interface Resuming {
  /** Told of this Resume alone, which may still go out again as the next one is asked for. */
  readonly onNotResumed: (why: QueueNotChanged) => void;
}

interface OfTheSession {
  readonly messageBox: WrittenMessage;
  readonly record: RecordAtom;
  readonly pending: Atom.Writable<ReadonlyArray<PendingMessage>>;
  readonly notSent: Atom.Writable<NotSent | undefined>;
}

export const makeQueueAtoms = (
  runtime: Atom.AtomRuntime<WindowClient>,
  { messageBox, notSent, pending, record }: OfTheSession,
) => {
  const { sessionId } = messageBox.ref;
  const claims = makeQueueClaims();
  const { busy, notice, onceAtATime, onceAtATimeOnEach, onceAtATimeOnTheWhole, wholeIsBusy } =
    claims;
  const edits = makeQueueEdits(runtime, { messageBox, record }, claims);
  const { beginEdit, cancelEdit, closeEditOnceSettled, editing, editOf, saveEdit } = edits;
  let movedToTheFront: QueuedMessageId | undefined;

  const clearFrontNoticeIfMessageLeft = (registry: AtomRegistry.AtomRegistry) => {
    if (registry.get(notice) !== "waitsInFront") {
      movedToTheFront = undefined;
    }
    if (
      movedToTheFront !== undefined &&
      !waitsIn(heldRecordOf(registry, record), movedToTheFront)
    ) {
      movedToTheFront = undefined;
      registry.set(notice, undefined);
    }
  };

  const untilSentAndLost = (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    connectionOpen: SubscriptionRef.SubscriptionRef<boolean>,
  ) =>
    AtomRegistry.toStream(registry, record).pipe(
      Stream.filter(
        (held) => AsyncResult.isSuccess(held) && itemItWasSentAs(held.value, id) !== undefined,
      ),
      Stream.runHead,
      Effect.andThen(
        SubscriptionRef.changes(connectionOpen).pipe(
          Stream.filter((open) => !open),
          Stream.runHead,
        ),
      ),
      Effect.as(undefined),
    );

  const sendNow = Atom.keepAlive(
    runtime.fn(
      (id: QueuedMessageId) =>
        onceAtATime(id, (registry, free) =>
          Effect.gen(function* () {
            registry.set(notSent, undefined);
            const { client, connectionOpen } = yield* connection;
            if (!(yield* SubscriptionRef.get(connectionOpen))) {
              registry.set(notSent, notReached);
              return;
            }
            const answered = askAgainOnceBack({
              ask: client.SendQueuedNow({ requestId: newRequestId(), sessionId, messageId: id }),
              connectionOpen,
              onWaitOver: free,
            }).pipe(
              Effect.map((outcome) => (outcome === "sent" ? undefined : outcome)),
              Effect.catchTag("Unanswered", () => Effect.undefined),
            );
            const told = yield* Effect.raceFirst(
              answered,
              untilSentAndLost(registry, id, connectionOpen),
            ).pipe(
              Effect.catch((error) =>
                Effect.sync(() => {
                  const held = heldRecordOf(registry, record);
                  if (!waitsIn(held, id)) {
                    return whyNotWaiting(held, id);
                  }
                  registry.set(
                    notSent,
                    error._tag === "NeverSent" ? notReached : notSentOf(error, openTurnOf(held)),
                  );
                  return undefined;
                }),
              ),
            );
            const leftTheFront =
              told === "waitsInFront" && !waitsIn(heldRecordOf(registry, record), id);
            if (told !== undefined && !leftTheFront) {
              movedToTheFront = told === "waitsInFront" ? id : undefined;
              registry.set(notice, told);
            }
          }),
        ),
      { concurrent: true },
    ),
  );

  const change = (
    id: QueuedMessageId,
    asking: (
      client: HostClient,
    ) => Effect.Effect<QueueChangeOutcome, Parameters<typeof notChangedOf>[0]>,
  ) =>
    onceAtATime(id, (registry) =>
      Effect.gen(function* () {
        const { client } = yield* connection;
        const outcome = yield* Effect.mapError(asking(client), notChangedOf);
        if (outcome !== "changed") {
          registry.set(notice, outcome);
        }
      }),
    );

  const remove = Atom.keepAlive(
    runtime.fn(
      (id: QueuedMessageId) =>
        change(id, (client) => client.RemoveQueuedMessage({ sessionId, messageId: id })),
      { concurrent: true },
    ),
  );

  const move = Atom.keepAlive(
    runtime.fn(
      ({ id, to }: { readonly id: QueuedMessageId; readonly to: QueueMove }) =>
        change(id, (client) => client.MoveQueuedMessage({ sessionId, messageId: id, move: to })),
      { concurrent: true },
    ),
  );

  const lostRemovals = Atom.keepAlive(Atom.make<ReadonlyArray<LostRemoval>>([]));

  const settleLostRemovals = (registry: AtomRegistry.AtomRegistry) => {
    const held = heldRecordOf(registry, record);
    const lost = registry.get(lostRemovals);
    const isTold = held !== undefined && lost.every(({ heldThen }) => heldThen !== held);
    if (lost.length === 0 || !isTold) {
      return;
    }
    registry.set(lostRemovals, []);
    if (lost.some(({ id }) => itemItWasSentAs(held, id) !== undefined)) {
      registry.update(notice, withSomeAlreadySent);
    }
  };

  const removeEach = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    ids: ReadonlyArray<QueuedMessageId>,
  ) {
    const { client } = yield* connection;
    const lost: Array<LostRemoval> = [];
    const removals = yield* Effect.forEach(
      ids,
      (id) =>
        client.RemoveQueuedMessage({ sessionId, messageId: id }).pipe(
          Effect.tapErrorTag("RpcClientError", () =>
            Effect.sync(() => lost.push({ id, heldThen: heldRecordOf(registry, record) })),
          ),
          Effect.result,
        ),
      { concurrency: removalsAtOnce },
    );
    const outcomes = removals.map((removal) => Option.getOrNull(Result.getSuccess(removal)));
    if (outcomes.includes("alreadySent")) {
      registry.update(notice, withSomeAlreadySent);
    }
    registry.set(lostRemovals, lost);
    settleLostRemovals(registry);
    const underEdit = registry.get(editing);
    const edited = underEdit === null ? null : (outcomes[ids.indexOf(underEdit)] ?? null);
    if (underEdit !== null && edited !== null && edited !== "alreadySent") {
      yield* closeEditOnceSettled(registry, underEdit, { wasSent: false });
    }
    yield* Effect.mapError(
      Effect.forEach(removals, Effect.fromResult, { discard: true }),
      (failure): QueueNotChanged =>
        failure._tag === "RpcClientError" ? { _tag: "NotAllAnswered", ids } : notChangedOf(failure),
    );
  });

  const clearAll = Atom.keepAlive(
    runtime.fn(
      (_: void, { registry }) => {
        const waiting = heldRecordOf(registry, record)?.queue.messages.map(({ id }) => id) ?? [];
        return onceAtATimeOnTheWhole(() =>
          onceAtATimeOnEach(waiting, () => removeEach(registry, waiting)),
        );
      },
      { concurrent: true },
    ),
  );

  const resume = Atom.keepAlive(
    runtime.fn(
      ({ onNotResumed }: Resuming) =>
        onceAtATimeOnTheWhole((_registry, free) =>
          Effect.gen(function* () {
            const { client, connectionOpen } = yield* connection;
            if (!(yield* SubscriptionRef.get(connectionOpen))) {
              return yield* Effect.fail<QueueNotChanged>(notReached);
            }
            return yield* askAgainOnceBack({
              ask: client.ResumeQueue({ requestId: newRequestId(), sessionId }),
              connectionOpen,
              onWaitOver: free,
            }).pipe(
              Effect.catchTag("Unanswered", () => Effect.void),
              Effect.mapError((error) =>
                error._tag === "NeverSent" ? notReached : notChangedOf(error),
              ),
            );
          }).pipe(Effect.catch((error) => Effect.sync(() => onNotResumed(error)))),
        ),
      { concurrent: true },
    ),
  );

  const followQueue = runtime.atom((get) =>
    Effect.gen(function* () {
      const { registry } = get;
      get.subscribe(
        record,
        (held) => {
          const all = registry.get(pending);
          const unsaved = unsavedOf(
            AsyncResult.getOrElse(held, () => undefined),
            all,
          );
          if (unsaved.length < all.length) {
            registry.set(pending, unsaved);
          }
          settleLostRemovals(registry);
          clearFrontNoticeIfMessageLeft(registry);
        },
        { immediate: true },
      );
      yield* edits.follow(get);
    }),
  );

  return {
    notice,
    busy,
    editing,
    editOf,
    sendNow,
    remove,
    move,
    wholeIsBusy,
    clearAll,
    resume,
    beginEdit,
    cancelEdit,
    saveEdit,
    followQueue,
  };
};

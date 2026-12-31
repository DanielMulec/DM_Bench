import { askAgainOnceBack, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, HostClient } from "@dm-bench/core/client";
import { ClientRequestId } from "@dm-bench/core/shapes";
import type { QueuedMessageId, QueueChangeOutcome, QueueMove } from "@dm-bench/core/shapes";
import { Effect, Option, Result, Stream, SubscriptionRef } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { makeQueueClaims } from "./queue-claims.ts";
import { makeQueueEdits } from "./queue-edits.ts";
import { itemItWasSentAs, notChangedOf, waitsIn } from "./queue-outcomes.ts";
import type { QueueNotChanged } from "./queue-outcomes.ts";
import { notReached, notSentOf } from "./sending.ts";
import type { NotSent } from "./sending.ts";
import { openTurnOf, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";
import type { WrittenMessage } from "./written-message.ts";

const removalsAtOnce = 8;

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const newRequestId = () => ClientRequestId.make(globalThis.crypto.randomUUID());

interface OfTheSession {
  readonly messageBox: WrittenMessage;
  readonly record: Atom.Atom<AsyncResult.AsyncResult<HeldRecord, unknown>>;
  readonly pending: Atom.Writable<ReadonlyArray<PendingMessage>>;
  readonly notSent: Atom.Writable<NotSent | undefined>;
}

/**
 * The atoms that act on a Session's Queued Messages, each action on a message once at a time.
 * `followQueue`, while mounted, follows an edit, and drops what the Host has saved from `pending`.
 */
export const makeQueueAtoms = (
  runtime: Atom.AtomRuntime<WindowClient>,
  { messageBox, notSent, pending, record }: OfTheSession,
) => {
  const { sessionId } = messageBox.ref;
  const claims = makeQueueClaims();
  const { busy, notice, onceAtATime, onceAtATimeOnEach, onceAtATimeOnTheWhole, wide } = claims;
  const edits = makeQueueEdits(runtime, { messageBox, record }, claims);
  const { beginEdit, cancelEdit, closeEditOfOneCleared, editing, editOf, saveEdit } = edits;

  const heldRecord = (registry: AtomRegistry.AtomRegistry) =>
    AsyncResult.getOrElse(registry.get(record), () => undefined);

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
                  if (!waitsIn(heldRecord(registry), id)) {
                    return "alreadySent" as const;
                  }
                  registry.set(
                    notSent,
                    error._tag === "NeverSent"
                      ? notReached
                      : notSentOf(error, openTurnOf(heldRecord(registry))),
                  );
                  return undefined;
                }),
              ),
            );
            if (told !== undefined) {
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
        if (outcome === "alreadySent") {
          registry.set(notice, "alreadySent");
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

  const removeEach = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    ids: ReadonlyArray<QueuedMessageId>,
  ) {
    const { client } = yield* connection;
    const removals = yield* Effect.forEach(
      ids,
      (messageId) => Effect.result(client.RemoveQueuedMessage({ sessionId, messageId })),
      { concurrency: removalsAtOnce },
    );
    const underEdit = registry.get(editing);
    const edited = underEdit === null ? undefined : removals[ids.indexOf(underEdit)];
    if (removals.some((removal) => Option.contains(Result.getSuccess(removal), "alreadySent"))) {
      registry.set(notice, "someAlreadySent");
    }
    const wentWithItsEdit =
      edited !== undefined && Option.contains(Result.getSuccess(edited), "changed");
    if (underEdit !== null && wentWithItsEdit) {
      yield* closeEditOfOneCleared(registry, underEdit);
    }
    yield* Effect.mapError(
      Effect.forEach(removals, Effect.fromResult, { discard: true }),
      notChangedOf,
    );
  });

  const clearAll = Atom.keepAlive(
    runtime.fn(
      (_: void, { registry }) => {
        const waiting = heldRecord(registry)?.queue.messages.map(({ id }) => id) ?? [];
        return onceAtATimeOnTheWhole("clearAll", () =>
          onceAtATimeOnEach(waiting, () => removeEach(registry, waiting)),
        );
      },
      { concurrent: true },
    ),
  );

  const resume = Atom.keepAlive(
    runtime.fn(
      (_: void) =>
        onceAtATimeOnTheWhole("resume", (_registry, free) =>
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
          }),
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
    wide,
    clearAll,
    resume,
    beginEdit,
    cancelEdit,
    saveEdit,
    followQueue,
  };
};

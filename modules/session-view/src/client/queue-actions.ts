import { askAgainOnceBack, editDraftOf, editedIn, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, HostClient, UnsentDraft } from "@dm-bench/core/client";
import { ClientRequestId } from "@dm-bench/core/shapes";
import type { QueuedMessageId, QueueChangeOutcome, QueueMove } from "@dm-bench/core/shapes";
import { Effect, Stream, SubscriptionRef } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { notCarriedOutOf } from "./not-carried-out.ts";
import type { NotCarriedOut, SharedRequestFailure } from "./not-carried-out.ts";
import { notReached, notSentOf } from "./sending.ts";
import type { NotSent } from "./sending.ts";
import { openTurnOf, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";
import { attachedAgain } from "./unsent-message.ts";
import { makeWrittenMessage, write, written } from "./written-message.ts";
import type { WrittenMessage } from "./written-message.ts";

/**
 * What the user is told of the queue: that a message was already sent as he acted on it, or waits in
 * front as no running Turn takes it, or that the one he edited was sent, and what became of his edit.
 */
export type QueueNotice =
  | "alreadySent"
  | "waitsInFront"
  | "editedOneSent"
  | "editKept"
  | "editDropped";

/** Why an edit, a removal or a move of a Queued Message came to nothing. */
export type QueueNotChanged =
  | {
      readonly _tag: "Refused";
      /** The refusal in the Host's words, or null where it no longer has the Session. */
      readonly detail: string | null;
    }
  | NotCarriedOut;

export interface QueuedToEdit {
  readonly id: QueuedMessageId;
  readonly unsent: UnsentDraft;
}

const notChangedOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly message: string }
    | { readonly _tag: "SessionNotFound" }
    | SharedRequestFailure,
): QueueNotChanged => {
  switch (failure._tag) {
    case "SendRefused":
      return { _tag: "Refused", detail: failure.message };
    case "SessionNotFound":
      return { _tag: "Refused", detail: null };
    default:
      return notCarriedOutOf(failure);
  }
};

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const newRequestId = () => ClientRequestId.make(globalThis.crypto.randomUUID());

const isEmpty = (text: string, images: ReadonlyArray<unknown>): boolean =>
  text.trim() === "" && images.length === 0;

const imageIdsOf = (images: UnsentDraft["images"]): string =>
  images.map(({ image }) => image.id).join();

const waitsIn = (record: HeldRecord | undefined, id: QueuedMessageId): boolean =>
  record?.queue.messages.some((message) => message.id === id) ?? true;

const wasSentAsEdited = (
  record: HeldRecord | undefined,
  id: QueuedMessageId,
  { images, text }: UnsentDraft,
): boolean =>
  record?.items.some(
    ({ content }) =>
      content._tag === "UserMessage" &&
      content.queuedAs === id &&
      content.text === text &&
      content.images.map((image) => image.id).join() === imageIdsOf(images),
  ) ?? false;

interface OfTheSession {
  readonly messageBox: WrittenMessage;
  readonly record: Atom.Atom<AsyncResult.AsyncResult<HeldRecord, unknown>>;
  readonly pending: Atom.Writable<ReadonlyArray<PendingMessage>>;
  readonly notSent: Atom.Writable<NotSent | undefined>;
}

/**
 * The atoms that act on a Session's Queued Messages, each action on a message once at a time. An edit
 * is a draft of its own, so it is open again after a reload; `followQueue`, while mounted, opens it
 * then, and closes it once its message no longer waits.
 */
export const makeQueueAtoms = (
  runtime: Atom.AtomRuntime<WindowClient>,
  { messageBox, notSent, pending, record }: OfTheSession,
) => {
  const { sessionId } = messageBox.ref;
  const notice = Atom.keepAlive(Atom.make<QueueNotice | undefined>(undefined));
  const busy = Atom.keepAlive(Atom.make<ReadonlySet<QueuedMessageId>>(new Set<QueuedMessageId>()));
  const editing = Atom.keepAlive(Atom.make<QueuedMessageId | null>(null));
  const editOf = Atom.family((id: QueuedMessageId) =>
    makeWrittenMessage(runtime, { ...messageBox.ref, draft: editDraftOf(id) }),
  );

  const heldRecord = (registry: AtomRegistry.AtomRegistry) =>
    AsyncResult.getOrElse(registry.get(record), () => undefined);

  const free = (registry: AtomRegistry.AtomRegistry, id: QueuedMessageId) =>
    Effect.sync(() =>
      registry.set(busy, new Set([...registry.get(busy)].filter((one) => one !== id))),
    );

  const onceAtATime = <A, E, R>(
    id: QueuedMessageId,
    act: (registry: AtomRegistry.AtomRegistry) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      if (registry.get(busy).has(id)) {
        return undefined;
      }
      registry.set(busy, new Set([...registry.get(busy), id]));
      registry.set(notice, undefined);
      return yield* Effect.ensuring(act(registry), free(registry, id));
    });

  const untilSentAndLost = (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    connectionOpen: SubscriptionRef.SubscriptionRef<boolean>,
  ) =>
    AtomRegistry.toStream(registry, record).pipe(
      Stream.filter((held) => AsyncResult.isSuccess(held) && !waitsIn(held.value, id)),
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
        onceAtATime(id, (registry) =>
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
              onWaitOver: free(registry, id),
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

  const closeEdit = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    release: "releaseImages" | "imagesMoved",
  ) {
    const { unsent } = yield* WindowClient;
    const edit = editOf(id);
    const images = registry.get(edit.attached);
    registry.set(editing, null);
    write(registry, edit, "", []);
    unsent.clear(edit.ref);
    yield* release === "releaseImages" ? edit.release(images) : Effect.void;
  });

  const beginEdit = Atom.keepAlive(
    runtime.fn(
      ({ id, unsent: message }: QueuedToEdit) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const { unsent } = yield* WindowClient;
          if (registry.get(editing) !== null) {
            return;
          }
          const edit = editOf(id);
          write(registry, edit, message.text, attachedAgain(message));
          unsent.keep(edit.ref, message);
          registry.set(notice, undefined);
          registry.set(editing, id);
        }),
      { concurrent: true },
    ),
  );

  const cancelEdit = Atom.keepAlive(
    runtime.fn(
      (_: void) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const id = registry.get(editing);
          if (id !== null && !registry.get(busy).has(id)) {
            yield* closeEdit(registry, id, "releaseImages");
          }
        }),
      { concurrent: true },
    ),
  );

  const closeEditOfOneSent = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
  ) {
    const { unsent } = yield* WindowClient;
    const { attached, images, text } = written(registry, editOf(id));
    const own = written(registry, messageBox);
    if (isEmpty(text, attached) || wasSentAsEdited(heldRecord(registry), id, { images, text })) {
      registry.set(notice, "editedOneSent");
    } else if (isEmpty(own.text, own.attached)) {
      write(registry, messageBox, text, attached);
      unsent.handBack(messageBox.ref, { text, images });
      registry.set(notice, "editKept");
      return yield* closeEdit(registry, id, "imagesMoved");
    } else {
      registry.set(notice, "editDropped");
    }
    return yield* closeEdit(registry, id, "releaseImages");
  });

  const saveEdit = Atom.keepAlive(
    runtime.fn(
      (_: void) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const id = registry.get(editing);
          if (id === null) {
            return;
          }
          yield* onceAtATime(id, () =>
            Effect.gen(function* () {
              const { images, text } = written(registry, editOf(id));
              const ids = images.map(({ image }) => image.id);
              const { client } = yield* connection;
              const outcome = yield* client
                .EditQueuedMessage({ sessionId, messageId: id, text, images: ids })
                .pipe(Effect.mapError(notChangedOf));
              if (outcome === "alreadySent") {
                return yield* closeEditOfOneSent(registry, id);
              }
              const now = written(registry, editOf(id));
              const asSaved = now.text === text && imageIdsOf(now.images) === imageIdsOf(images);
              return asSaved ? yield* closeEdit(registry, id, "releaseImages") : undefined;
            }),
          );
        }),
      { concurrent: true },
    ),
  );

  const editedOneSent = Atom.make((get) => {
    const id = get(editing);
    const held = AsyncResult.getOrElse(get(record), () => undefined);
    const mayClose =
      id !== null &&
      !waitsIn(held, id) &&
      !get(busy).has(id) &&
      !get(messageBox.settling) &&
      !get(editOf(id).settling);
    return mayClose ? id : null;
  });

  const followQueue = runtime.atom((get) =>
    Effect.gen(function* () {
      const { registry } = get;
      const services = yield* Effect.context<WindowClient>();
      const { unsent } = yield* WindowClient;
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
      const drafts = yield* unsent.draftsOf(messageBox.ref);
      const [left] = drafts.flatMap((draft) => editedIn(draft) ?? []);
      if (left !== undefined && registry.get(editing) === null) {
        registry.set(editing, left);
      }
      get.subscribe(
        editedOneSent,
        (id) => {
          if (id !== null) {
            Effect.runSyncWith(services)(closeEditOfOneSent(registry, id));
          }
        },
        { immediate: true },
      );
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
    beginEdit,
    cancelEdit,
    saveEdit,
    followQueue,
  };
};

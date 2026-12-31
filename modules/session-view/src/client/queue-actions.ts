import {
  askAgainOnceBack,
  editDraftOf,
  editedIn,
  sameDraft,
  WindowClient,
} from "@dm-bench/core/client";
import type { HeldRecord, HostClient, UnsentDraft } from "@dm-bench/core/client";
import { ClientRequestId } from "@dm-bench/core/shapes";
import type {
  QueuedMessageId,
  QueueChangeOutcome,
  QueueMove,
  SendRefusal,
} from "@dm-bench/core/shapes";
import { Effect, Option, Stream, SubscriptionRef } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { notCarriedOutOf } from "./not-carried-out.ts";
import type { NotCarriedOut, SharedRequestFailure } from "./not-carried-out.ts";
import { notReached, notSentOf } from "./sending.ts";
import type { NotSent } from "./sending.ts";
import { openTurnOf, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";
import { attachedAgain } from "./unsent-message.ts";
import { isStillAsWritten, makeWrittenMessage, write, written } from "./written-message.ts";
import type { Written, WrittenMessage } from "./written-message.ts";

export type QueueNotice =
  | "alreadySent"
  | "waitsInFront"
  | "editedOneSent"
  | "editKept"
  | "editDropped";

/** Why an edit, a removal or a move of a Queued Message came to nothing. */
export type QueueNotChanged =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | NotCarriedOut;

export interface QueuedToEdit {
  readonly id: QueuedMessageId;
  readonly unsent: UnsentDraft;
}

interface OpenEdit {
  readonly id: QueuedMessageId;
  /** What an edit that changed nothing equals; unknown for one kept without it. */
  readonly editedFrom: UnsentDraft | undefined;
}

const notChangedOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly reason: SendRefusal }
    | { readonly _tag: "SessionNotFound" }
    | SharedRequestFailure,
): QueueNotChanged => {
  switch (failure._tag) {
    case "SendRefused":
      return { _tag: "Refused", reason: failure.reason };
    case "SessionNotFound":
      return { _tag: "Refused", reason: "sessionNotFound" };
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

const itemItWasSentAs = (record: HeldRecord | undefined, id: QueuedMessageId) =>
  record?.items.flatMap(({ content }) =>
    content._tag === "UserMessage" && content.queuedAs === id ? [content] : [],
  )[0];

const wasSentAsEdited = (
  record: HeldRecord | undefined,
  id: QueuedMessageId,
  { images, text }: UnsentDraft,
): boolean => {
  const sent = itemItWasSentAs(record, id);
  return sent?.text === text && sent.images.map((image) => image.id).join() === imageIdsOf(images);
};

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
  const busy = Atom.keepAlive(
    Atom.make<ReadonlyMap<QueuedMessageId, symbol>>(new Map<QueuedMessageId, symbol>()),
  );
  const openEdit = Atom.keepAlive(Atom.make<OpenEdit | null>(null));
  const editing = Atom.make((get) => get(openEdit)?.id ?? null);
  const editOf = Atom.family((id: QueuedMessageId) =>
    makeWrittenMessage(runtime, { ...messageBox.ref, draft: editDraftOf(id) }),
  );
  const settlingWith = Atom.family((id: QueuedMessageId) =>
    Atom.make((get) => get(messageBox.settling) || get(editOf(id).settling)),
  );

  const heldRecord = (registry: AtomRegistry.AtomRegistry) =>
    AsyncResult.getOrElse(registry.get(record), () => undefined);

  const freeIfClaimedBy = (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    action: symbol,
  ) =>
    Effect.sync(() => {
      const claimed = registry.get(busy);
      if (claimed.get(id) === action) {
        registry.set(busy, new Map([...claimed].filter(([one]) => one !== id)));
      }
    });

  const onceAtATime = <A, E, R>(
    id: QueuedMessageId,
    act: (registry: AtomRegistry.AtomRegistry, free: Effect.Effect<void>) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      if (registry.get(busy).has(id)) {
        return undefined;
      }
      const action = Symbol(id);
      const free = freeIfClaimedBy(registry, id, action);
      registry.set(busy, new Map([...registry.get(busy), [id, action]]));
      registry.set(notice, undefined);
      return yield* Effect.ensuring(act(registry, free), free);
    });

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

  const closeEdit = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    release: "releaseImages" | "imagesMoved",
  ) {
    const { unsent } = yield* WindowClient;
    const edit = editOf(id);
    const images = registry.get(edit.attached);
    registry.set(openEdit, null);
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
          unsent.keep(edit.ref, { ...message, editedFrom: message });
          registry.set(notice, undefined);
          registry.set(openEdit, { id, editedFrom: message });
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
    const editedFrom = registry.get(openEdit)?.editedFrom;
    const changedNothing =
      attached.length === images.length &&
      ((editedFrom !== undefined && sameDraft(editedFrom, { images, text })) ||
        wasSentAsEdited(heldRecord(registry), id, { images, text }));
    if (isEmpty(text, attached) || changedNothing) {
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

  const goOnEditing = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    { images, text }: Written,
  ) {
    const { unsent } = yield* WindowClient;
    const editedFrom = { images, text };
    unsent.keep(editOf(id).ref, { editedFrom });
    registry.set(openEdit, { id, editedFrom });
  });

  const untilSettled = (registry: AtomRegistry.AtomRegistry, id: QueuedMessageId) =>
    AtomRegistry.toStream(registry, settlingWith(id)).pipe(
      Stream.filter((settling) => !settling),
      Stream.runHead,
    );

  const saveEdit = Atom.keepAlive(
    runtime.fn(
      (_: void) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const id = registry.get(editing);
          if (id === null || Option.isNone(registry.get(editOf(id).imagesToSend))) {
            return;
          }
          yield* onceAtATime(id, () =>
            Effect.gen(function* () {
              const edit = editOf(id);
              const saved = written(registry, edit);
              const images = saved.images.map(({ image }) => image.id);
              const { client } = yield* connection;
              const outcome = yield* client
                .EditQueuedMessage({ sessionId, messageId: id, text: saved.text, images })
                .pipe(Effect.mapError(notChangedOf));
              if (outcome === "alreadySent") {
                yield* untilSettled(registry, id);
                return yield* closeEditOfOneSent(registry, id);
              }
              return isStillAsWritten(registry, edit, saved)
                ? yield* closeEdit(registry, id, "releaseImages")
                : yield* goOnEditing(registry, id, saved);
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
      id !== null && !waitsIn(held, id) && !get(busy).has(id) && !get(settlingWith(id));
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
      if (left !== undefined) {
        const { editedFrom } = yield* unsent.kept(editOf(left).ref);
        if (registry.get(openEdit) === null) {
          registry.set(openEdit, { id: left, editedFrom });
        }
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

import {
  editDraftOf,
  editedIn,
  sameDraft,
  WindowClient,
  withHandedBack,
} from "@dm-bench/core/client";
import type { HeldRecord, UnsentDraft } from "@dm-bench/core/client";
import type { QueuedMessageId } from "@dm-bench/core/shapes";
import { Effect, Option, Stream } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { heldRecordOf } from "./held-record.ts";
import type { RecordAtom } from "./held-record.ts";
import type { QueueClaims } from "./queue-claims.ts";
import { itemItWasSentAs, notChangedOf, waitsIn, withClearedEditKept } from "./queue-outcomes.ts";
import { attachedAgain } from "./unsent-message.ts";
import { isStillAsWritten, makeWrittenMessage, write, written } from "./written-message.ts";
import type { Written, WrittenMessage } from "./written-message.ts";

export interface QueuedToEdit {
  readonly id: QueuedMessageId;
  readonly unsent: UnsentDraft;
}

interface OpenEdit {
  readonly id: QueuedMessageId;
  /** What an edit that changed nothing equals; unknown for one kept without it. */
  readonly editedFrom: UnsentDraft | undefined;
}

const isEmpty = (text: string, images: ReadonlyArray<unknown>): boolean =>
  text.trim() === "" && images.length === 0;

const wasSentAsEdited = (
  record: HeldRecord | undefined,
  id: QueuedMessageId,
  edited: UnsentDraft,
): boolean => {
  const sent = itemItWasSentAs(record, id);
  const images = sent?.images.map((image) => ({ image, name: "" })) ?? [];
  return sent !== undefined && sameDraft({ text: sent.text, images }, edited);
};

interface EditedIn {
  readonly messageBox: WrittenMessage;
  readonly record: RecordAtom;
}

/**
 * The atoms that edit a Session's Queued Messages, one at a time. An edit is a draft of its own, so
 * `follow` opens it again after a reload, and closes it once its message no longer waits.
 */
export const makeQueueEdits = (
  runtime: Atom.AtomRuntime<WindowClient>,
  { messageBox, record }: EditedIn,
  { busy, notice, onceAtATime }: QueueClaims,
) => {
  const { sessionId } = messageBox.ref;
  const openEdit = Atom.keepAlive(Atom.make<OpenEdit | null>(null));
  const editing = Atom.make((get) => get(openEdit)?.id ?? null);
  const editOf = Atom.family((id: QueuedMessageId) =>
    makeWrittenMessage(runtime, { ...messageBox.ref, draft: editDraftOf(id) }),
  );
  const settlingWith = Atom.family((id: QueuedMessageId) =>
    Atom.make((get) => get(messageBox.settling) || get(editOf(id).settling)),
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

  const holdsNothingNew = (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    { attached, images, text }: Written,
  ): boolean => {
    const editedFrom = registry.get(openEdit)?.editedFrom;
    const changedNothing =
      attached.length === images.length &&
      ((editedFrom !== undefined && sameDraft(editedFrom, { images, text })) ||
        wasSentAsEdited(heldRecordOf(registry, record), id, { images, text }));
    return isEmpty(text, attached) || changedNothing;
  };

  const closeEditOfOneSent = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
  ) {
    const { unsent } = yield* WindowClient;
    const edited = written(registry, editOf(id));
    const { attached, images, text } = edited;
    const own = written(registry, messageBox);
    if (holdsNothingNew(registry, id, edited)) {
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

  // Orca hands the changed text of an edit back behind what its box holds as the message goes (#105).
  const closeEditOfOneRemoved = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
  ) {
    const { unsent } = yield* WindowClient;
    const edited = written(registry, editOf(id));
    if (holdsNothingNew(registry, id, edited)) {
      return yield* closeEdit(registry, id, "releaseImages");
    }
    const own = written(registry, messageBox);
    const together = withHandedBack(own, edited);
    write(registry, messageBox, together.text, [...own.attached, ...edited.attached]);
    unsent.handBack(messageBox.ref, { text: edited.text, images: edited.images });
    registry.update(notice, withClearedEditKept);
    return yield* closeEdit(registry, id, "imagesMoved");
  });

  const closeEditOnceSettled = (
    registry: AtomRegistry.AtomRegistry,
    id: QueuedMessageId,
    { wasSent }: { readonly wasSent: boolean },
  ) =>
    Effect.andThen(
      untilSettled(registry, id),
      wasSent ? closeEditOfOneSent(registry, id) : closeEditOfOneRemoved(registry, id),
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
              const { client } = yield* (yield* WindowClient).connection;
              const outcome = yield* client
                .EditQueuedMessage({ sessionId, messageId: id, text: saved.text, images })
                .pipe(Effect.mapError(notChangedOf));
              if (outcome !== "changed") {
                return yield* closeEditOnceSettled(registry, id, {
                  wasSent: outcome === "alreadySent",
                });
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

  const editedOneGone = Atom.make((get) => {
    const id = get(editing);
    const held = AsyncResult.getOrElse(get(record), () => undefined);
    const mayClose =
      id !== null && !waitsIn(held, id) && !get(busy).has(id) && !get(settlingWith(id));
    return mayClose ? id : null;
  });

  const openEditLeft = Effect.fnUntraced(function* (
    registry: AtomRegistry.AtomRegistry,
    mayOpen: (id: QueuedMessageId) => boolean,
  ) {
    const { unsent } = yield* WindowClient;
    const drafts = yield* unsent.draftsOf(messageBox.ref);
    const left = drafts.flatMap((draft) => editedIn(draft) ?? []).find(mayOpen);
    if (left !== undefined) {
      const { editedFrom } = yield* unsent.kept(editOf(left).ref);
      if (registry.get(openEdit) === null) {
        registry.set(openEdit, { id: left, editedFrom });
      }
    }
  });

  const follow = Effect.fnUntraced(function* (get: Atom.AtomContext) {
    const { registry } = get;
    const services = yield* Effect.context<WindowClient>();
    const { unsent } = yield* WindowClient;
    yield* openEditLeft(registry, () => true);
    get.subscribe(
      editedOneGone,
      (id) => {
        if (id !== null) {
          const wasSent = itemItWasSentAs(heldRecordOf(registry, record), id) !== undefined;
          const close = wasSent ? closeEditOfOneSent : closeEditOfOneRemoved;
          Effect.runSyncWith(services)(close(registry, id));
        }
      },
      { immediate: true },
    );
    yield* unsent.hydrated;
    yield* openEditLeft(registry, (id) => waitsIn(heldRecordOf(registry, record), id));
  });

  return {
    editing,
    editOf,
    beginEdit,
    cancelEdit,
    saveEdit,
    closeEditOnceSettled,
    follow,
  };
};

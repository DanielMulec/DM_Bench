import { sameDraft } from "@dm-bench/core/client";
import type { DraftRef, UnsentDraft, WindowClient } from "@dm-bench/core/client";
import type { StoredImage } from "@dm-bench/core/shapes";
import { Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { AtomRegistry } from "effect/reactivity";

import { makeAttachedAtoms, storedImagesOf } from "./attached-images.ts";
import type { AttachedAtoms, AttachedImage } from "./attached-images.ts";
import { keptImagesOf, makeUnsentAtoms } from "./unsent-message.ts";

/** The atoms of one message being written in the message box, kept as the draft `ref` names. */
export interface WrittenMessage {
  readonly ref: DraftRef;
  readonly draft: Atom.Writable<string>;
  readonly attached: Atom.Writable<ReadonlyArray<AttachedImage>>;
  /** Keeps every change of the two, once it is mounted. */
  readonly persistDraft: Atom.Atom<unknown>;
  /** The images it has, once what was kept is read and each is stored; none until then. */
  readonly imagesToSend: Atom.Atom<Option.Option<ReadonlyArray<StoredImage>>>;
  /** Whether what was kept of it is still being read, or an image is on its way into it. */
  readonly settling: Atom.Atom<boolean>;
  readonly refusedFiles: AttachedAtoms["refused"];
  readonly attach: AttachedAtoms["attach"];
  readonly removeAttached: AttachedAtoms["remove"];
  readonly release: AttachedAtoms["release"];
  readonly image: AttachedAtoms["image"];
}

export const makeWrittenMessage = (
  runtime: Atom.AtomRuntime<WindowClient>,
  ref: DraftRef,
): WrittenMessage => {
  const { attached, draft, kept, persistDraft } = makeUnsentAtoms(runtime, ref);
  const attachedAtoms = makeAttachedAtoms(runtime, attached, kept);
  const reading = Atom.make(
    (get) => AsyncResult.isInitial(get(kept)) || get(attachedAtoms.checking) > 0,
  );
  const imagesToSend = Atom.make((get) =>
    get(reading) ? Option.none() : storedImagesOf(get(attached)),
  );
  const settling = Atom.make(
    (get) => get(reading) || get(attached).some(({ state }) => state._tag === "Uploading"),
  );
  return {
    ref,
    draft,
    attached,
    persistDraft,
    imagesToSend,
    settling,
    refusedFiles: attachedAtoms.refused,
    attach: attachedAtoms.attach,
    removeAttached: attachedAtoms.remove,
    release: attachedAtoms.release,
    image: attachedAtoms.image,
  };
};

/** What is written at one moment: its text and its stored images, and every image attached. */
export interface Written extends UnsentDraft {
  readonly attached: ReadonlyArray<AttachedImage>;
}

export const written = (
  registry: AtomRegistry.AtomRegistry,
  { attached, draft }: Pick<WrittenMessage, "attached" | "draft">,
): Written => {
  const images = registry.get(attached);
  return { text: registry.get(draft), images: keptImagesOf(images), attached: images };
};

/**
 * Whether nothing was written, attached, stored or picked since `before`, also no image still on its
 * way.
 */
export const isStillAsWritten = (
  registry: AtomRegistry.AtomRegistry,
  message: Pick<WrittenMessage, "attached" | "draft" | "settling">,
  before: Written,
): boolean => {
  const now = written(registry, message);
  return (
    !registry.get(message.settling) &&
    sameDraft(now, before) &&
    now.attached.length === before.attached.length &&
    now.attached.every(({ key, state }, place) => {
      const then = before.attached[place];
      return key === then?.key && state._tag === then.state._tag;
    })
  );
};

export const write = (
  registry: AtomRegistry.AtomRegistry,
  into: Pick<WrittenMessage, "attached" | "draft" | "refusedFiles">,
  text: string,
  images: ReadonlyArray<AttachedImage>,
): void => {
  registry.set(into.draft, text);
  registry.set(into.attached, images);
  registry.set(into.refusedFiles, []);
};

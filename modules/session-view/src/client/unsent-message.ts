import { nothingUnsent, WindowClient } from "@dm-bench/core/client";
import type { DraftRef, UnsentDraft } from "@dm-bench/core/client";
import { Effect, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

import type { AttachedImage } from "./attached-images.ts";

/** The images as they are kept; one still on its way, or that failed, has no stored file to name. */
export const keptImagesOf = (attached: ReadonlyArray<AttachedImage>): UnsentDraft["images"] =>
  attached.flatMap(({ name, state }) =>
    state._tag === "Stored" ? [{ image: state.image, name }] : [],
  );

/** The images as attached ones, each shown from the Host. */
export const attachedAgain = ({
  images,
}: Pick<UnsentDraft, "images">): ReadonlyArray<AttachedImage> =>
  images.map(({ image, name }) => ({
    key: image.id,
    name,
    size: image.size,
    preview: null,
    state: { _tag: "Stored", image },
  }));

/**
 * The atoms of a message being written, for the page's life: its text and its images, each as it
 * was kept until it is changed here, also where that is read only after the page stopped waiting for
 * it. `persistDraft`, once mounted, keeps every change from then on.
 */
export const makeUnsentAtoms = (runtime: Atom.AtomRuntime<WindowClient>, ref: DraftRef) => {
  const kept = Atom.keepAlive(
    runtime.atom(
      Stream.unwrap(
        Effect.map(WindowClient, ({ unsent }) =>
          Stream.concat(
            Stream.fromEffect(unsent.kept(ref)),
            Stream.fromEffect(Effect.andThen(unsent.hydrated, unsent.kept(ref))),
          ),
        ),
      ),
    ),
  );
  const asKeptUntilChanged = <A>(asKept: (kept: UnsentDraft) => A) => {
    const changed = Atom.keepAlive(Atom.make<{ readonly to: A } | null>(null));
    const shown = Atom.keepAlive(
      Atom.writable(
        (get) => {
          const change = get(changed);
          return change === null
            ? asKept(AsyncResult.getOrElse(get(kept), () => nothingUnsent))
            : change.to;
        },
        (ctx, to: A) => ctx.set(changed, { to }),
      ),
    );
    const onChange = (get: Atom.AtomContext, keep: (to: A) => void) =>
      get.subscribe(changed, (change) => (change === null ? undefined : keep(change.to)));
    return { shown, onChange };
  };
  const draft = asKeptUntilChanged(({ text }) => text);
  const attached = asKeptUntilChanged(attachedAgain);
  const persistDraft = Atom.keepAlive(
    runtime.atom((get) =>
      Effect.map(WindowClient, ({ unsent }) => {
        draft.onChange(get, (text) => unsent.keep(ref, { text }));
        attached.onChange(get, (images) => unsent.keep(ref, { images: keptImagesOf(images) }));
      }),
    ),
  );
  return { kept, draft: draft.shown, attached: attached.shown, persistDraft };
};

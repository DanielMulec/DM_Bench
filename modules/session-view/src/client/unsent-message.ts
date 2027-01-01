import { nothingUnsent, WindowClient } from "@dm-bench/core/client";
import type { DraftRef, UnsentDraft } from "@dm-bench/core/client";
import { Effect, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

import type { AttachedImage } from "./attached-images.ts";

export const keptImagesOf = (attached: ReadonlyArray<AttachedImage>): UnsentDraft["images"] =>
  attached.flatMap(({ name, state }) =>
    state._tag === "Stored" ? [{ image: state.image, name }] : [],
  );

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

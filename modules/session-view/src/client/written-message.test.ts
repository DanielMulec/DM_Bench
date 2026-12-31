import { ImageId, StoredImage } from "@dm-bench/core/shapes";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import type { AttachedImage, AttachedState } from "./attached-images.ts";
import { isStillAsWritten, written } from "./written-message.ts";

const storedAs = (id: string): AttachedState => ({
  _tag: "Stored",
  image: StoredImage.make({ id: ImageId.make(id), type: "image/png", size: 12 }),
});
const stored = storedAs("00000000-0000-4000-8000-000000000001");
const storedAnew = storedAs("00000000-0000-4000-8000-000000000002");
const uploading: AttachedState = { _tag: "Uploading" };
const failed: AttachedState = { _tag: "Failed", why: { _tag: "Unreadable" } };

const attachedAs = (state: AttachedState): AttachedImage => ({
  key: "one",
  name: "circle.png",
  size: 12,
  preview: null,
  state,
});

describe("whether a message is still as it was written", () => {
  it.each([
    { what: "the same stored image", then: stored, now: stored, still: true },
    { what: "an image that was stored since", then: uploading, now: stored, still: false },
    { what: "an image that failed since", then: uploading, now: failed, still: false },
    { what: "another stored file", then: stored, now: storedAnew, still: false },
  ])("is $still for $what under the same key", ({ now, still, then }) => {
    const registry = AtomRegistry.make();
    onTestFinished(() => registry.dispose());
    const message = {
      draft: Atom.keepAlive(Atom.make("Edited.")),
      attached: Atom.keepAlive(Atom.make<ReadonlyArray<AttachedImage>>([attachedAs(then)])),
      settling: Atom.make(false),
    };
    const before = written(registry, message);

    registry.set(message.attached, [attachedAs(now)]);

    expect(isStillAsWritten(registry, message, before)).toBe(still);
  });
});

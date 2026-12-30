import { nothingUnsent, WindowClient } from "@dm-bench/core/client";
import type { UnsentDraft } from "@dm-bench/core/client";
import { HostId, ImageId, SessionId, StoredImage } from "@dm-bench/core/shapes";
import { Deferred, Effect, Layer, SubscriptionRef } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { makeSessionAtoms } from "./session-atoms.ts";

const session = { hostId: HostId.make("a-host"), sessionId: SessionId.make("a-session") };
const image = StoredImage.make({
  id: ImageId.make("00000000-0000-4000-8000-000000000001"),
  type: "image/png",
  size: 12,
});

/** A Window whose kept draft is told once the test says so, and what the Session's box asks of it. */
const windowReading = () => {
  const kept = Deferred.makeUnsafe<UnsentDraft>();
  const cleared: Array<string> = [];
  const sent: Array<unknown> = [];
  const window: WindowClient["Service"] = Object.assign(Object.create(null), {
    unsent: {
      kept: () => Deferred.await(kept),
      keep: () => undefined,
      clear: (ref: { readonly sessionId: string }) => cleared.push(ref.sessionId),
    },
    connection: Effect.succeed({
      client: {
        SendMessage: (message: unknown) => Effect.sync(() => void sent.push(message)),
      },
      connectionOpen: Effect.runSync(SubscriptionRef.make(true)),
    }),
  });
  return { cleared, kept, layer: Layer.succeed(WindowClient)(window), sent };
};

describe("sending a Session's message", () => {
  it("does nothing until the kept draft is read, and then takes the image kept with it", async () => {
    const { cleared, kept, layer, sent } = windowReading();
    const atoms = makeSessionAtoms(Atom.runtime(layer))(session);
    const registry = AtomRegistry.make();
    onTestFinished(() => {
      registry.dispose();
      Deferred.doneUnsafe(kept, Effect.succeed(nothingUnsent));
    });
    registry.mount(atoms.send);
    registry.set(atoms.draft, "Typed meanwhile");

    registry.set(atoms.send, undefined);
    await expect.poll(() => registry.get(atoms.send)._tag).toBe("Success");

    expect({ cleared, sent }).toEqual({ cleared: [], sent: [] });
    expect(registry.get(atoms.draft)).toBe("Typed meanwhile");
    expect(registry.get(atoms.pending)).toEqual([]);

    Deferred.doneUnsafe(
      kept,
      Effect.succeed({ ...nothingUnsent, images: [{ image, name: "circle.png" }] }),
    );
    await expect.poll(() => registry.get(atoms.attached)).toHaveLength(1);
    registry.set(atoms.send, undefined);

    await expect
      .poll(() => sent)
      .toEqual([expect.objectContaining({ text: "Typed meanwhile", images: [image.id] })]);
    expect(cleared).toEqual([session.sessionId]);
    expect(registry.get(atoms.draft)).toBe("");
  });
});

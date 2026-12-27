/**
 * The Window's state as Effect atoms, which the frame binds to React. The atoms hold no
 * React themselves.
 */
import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { Atom } from "effect/reactivity";

import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";
import { connecting, WindowClient } from "./window.ts";

/** The Window in a browser page, with the channel the Shell offers on that page. */
export const windowInPage: Layer.Layer<WindowClient> = WindowClient.layer.pipe(
  Layer.provide([Shell.ofPage, PageAddress.browser]),
);

/** The Window's state and what the user can ask of it, as atoms. */
export const makeWindowAtoms = (layer: Layer.Layer<WindowClient>) => {
  // The Window lives as long as its page, and so do its atoms: what the user asked for
  // runs to its end, also when the control it was asked from is gone.
  const runtime = Atom.keepAlive(Atom.runtime(layer));
  return {
    /** The Window's runtime, on which a Module makes atoms of its own. */
    runtime,
    state: Atom.keepAlive(
      runtime.atom(
        Stream.unwrap(Effect.map(WindowClient, (window) => SubscriptionRef.changes(window.state))),
        { initialValue: connecting },
      ),
    ),
    pickFolder: Atom.keepAlive(
      runtime.fn(() => Effect.flatMap(WindowClient, (window) => window.pickFolder), {
        concurrent: false,
      }),
    ),
    startSession: Atom.keepAlive(
      runtime.fn(() => Effect.flatMap(WindowClient, (window) => window.startSession), {
        concurrent: false,
      }),
    ),
  };
};

export type WindowAtoms = ReturnType<typeof makeWindowAtoms>;

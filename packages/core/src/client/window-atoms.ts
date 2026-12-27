import { Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { Atom } from "effect/reactivity";

import type { BenchSettings, BenchSettingsChange, ProjectId } from "../shapes.ts";
import type { SessionRef } from "./held.ts";
import { BrowserStorage } from "./browser-storage.ts";
import { Notifier } from "./notifications.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";
import { WindowClient } from "./window.ts";
import { connecting } from "./window-state.ts";

/**
 * The Window in a browser page, with the channel the Shell offers on that page, which also
 * shows its notifications.
 */
export const windowInPage: Layer.Layer<WindowClient> = WindowClient.layer.pipe(
  Layer.provide(Notifier.ofShell),
  Layer.provide([Shell.ofPage, PageAddress.browser, BrowserStorage.browser]),
);

/**
 * The Window's state and what the user can ask of it, as Effect atoms, which the frame binds
 * to React (ADR 0012). The Window lives as long as its page, and so do its atoms: what the
 * user asked for runs to its end, also when the control it was asked from is gone. A change
 * of the settings, a rename and a delete each run to their end beside the others; of the
 * opens, a later click wins. `runtime` is the Window's runtime, on which a Module makes atoms
 * of its own.
 */
export const makeWindowAtoms = (layer: Layer.Layer<WindowClient>) => {
  const runtime = Atom.keepAlive(Atom.runtime(layer));
  return {
    runtime,
    state: Atom.keepAlive(
      runtime.atom(
        Stream.unwrap(Effect.map(WindowClient, (window) => SubscriptionRef.changes(window.state))),
        { initialValue: connecting },
      ),
    ),
    inFront: Atom.keepAlive(
      runtime.atom(
        Stream.unwrap(
          Effect.map(WindowClient, (window) => SubscriptionRef.changes(window.inFront)),
        ),
        { initialValue: false },
      ),
    ),
    benchSettings: Atom.keepAlive(
      runtime.atom(
        Stream.unwrap(
          Effect.map(WindowClient, (window) => SubscriptionRef.changes(window.benchSettings)),
        ),
        { initialValue: Option.none<BenchSettings>() },
      ),
    ),
    changeBenchSettings: Atom.keepAlive(
      runtime.fn(
        (change: BenchSettingsChange) =>
          Effect.flatMap(WindowClient, (window) => window.changeBenchSettings(change)),
        { concurrent: true },
      ),
    ),
    pickFolder: Atom.keepAlive(
      runtime.fn(() => Effect.flatMap(WindowClient, (window) => window.pickFolder), {
        concurrent: false,
      }),
    ),
    startSession: Atom.keepAlive(
      runtime.fn(
        (projectId: ProjectId) =>
          Effect.flatMap(WindowClient, (window) => window.startSession(projectId)),
        { concurrent: false },
      ),
    ),
    rename: Atom.keepAlive(
      runtime.fn(
        ({ ref, title }: { readonly ref: SessionRef; readonly title: string }) =>
          Effect.flatMap(WindowClient, (window) => window.rename(ref, title)),
        { concurrent: true },
      ),
    ),
    delete: Atom.keepAlive(
      runtime.fn(
        (ref: SessionRef) => Effect.flatMap(WindowClient, (window) => window.delete(ref)),
        { concurrent: true },
      ),
    ),
    open: Atom.keepAlive(
      runtime.fn((ref: SessionRef) => Effect.flatMap(WindowClient, (window) => window.open(ref)), {
        concurrent: false,
      }),
    ),
  };
};

export type WindowAtoms = ReturnType<typeof makeWindowAtoms>;

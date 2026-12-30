import { Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { Atom } from "effect/reactivity";

import type { BenchSettings, BenchSettingsChange, ProjectId } from "../shapes.ts";
import type { ProjectRef, SessionRef } from "./held.ts";
import { BrowserStorage } from "./browser-storage.ts";
import { Notifier } from "./notifications.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";
import { UnsentDrafts } from "./unsent/drafts.ts";
import { WindowClient } from "./window.ts";
import { connecting } from "./window-state.ts";
import type { SettingsAt } from "./window-state.ts";

export const windowInPage: Layer.Layer<WindowClient> = WindowClient.layer.pipe(
  Layer.provide(Notifier.ofShell),
  Layer.provide([Shell.ofPage, PageAddress.browser, BrowserStorage.browser, UnsentDrafts.browser]),
);

/**
 * The Window's state and what the user can ask of it, as Effect atoms, which the frame binds
 * to React (ADR 0012). What the user asked for goes on when the control it was asked from is
 * gone. `runtime` is the Window's runtime, on which a Module makes atoms of its own.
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
    changeProjectTrust: Atom.keepAlive(
      runtime.fn(
        ({ on, project }: { readonly project: ProjectRef; readonly on: boolean }) =>
          Effect.flatMap(WindowClient, (window) => window.changeProjectTrust(project, on)),
        { concurrent: true },
      ),
    ),
    openSettings: Atom.keepAlive(
      runtime.fn(
        (at: SettingsAt) => Effect.flatMap(WindowClient, (window) => window.openSettings(at)),
        { concurrent: true },
      ),
    ),
    closeSettings: Atom.keepAlive(
      runtime.fn(() => Effect.flatMap(WindowClient, (window) => window.closeSettings), {
        concurrent: true,
      }),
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
    tellNotCopied: Atom.keepAlive(
      runtime.fn(() => Effect.flatMap(WindowClient, (window) => window.tellNotCopied), {
        concurrent: true,
      }),
    ),
    open: Atom.keepAlive(
      runtime.fn((ref: SessionRef) => Effect.flatMap(WindowClient, (window) => window.open(ref)), {
        concurrent: false,
      }),
    ),
  };
};

export type WindowAtoms = ReturnType<typeof makeWindowAtoms>;

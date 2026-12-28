import type { Atom } from "effect/reactivity";
import type { ComponentType, ReactNode } from "react";

import type { OpenSession, WindowClient } from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";

export interface MainViewProps {
  readonly open: OpenSession;
  /** The Harness that sending a message reaches, or null when the Host has none. */
  readonly harness: HarnessDescription | null;
  /** The Session's head, with its title and Project, which the view sets atop its column. */
  readonly head: ReactNode;
  /**
   * Whether the Settings page covers the view, which stays drawn beneath it: the view then
   * opens nothing over the Window and keeps where the user had scrolled to.
   */
  readonly covered: boolean;
}

export interface WindowServices {
  /** The Window's runtime, on which the Module makes its atoms as it starts. */
  readonly runtime: Atom.AtomRuntime<WindowClient>;
}

/** What a Module brings to the Window's interface: what it fills of the frame's Slots. */
export interface WindowModule {
  readonly id: string;
  /**
   * Fills the Slot for the view in the main area, which shows the open Session. It is made
   * once, when the Window starts.
   */
  readonly mainView?: (window: WindowServices) => ComponentType<MainViewProps>;
}

/**
 * The view that fills the main area: the first Module's that fills that Slot. The frame names
 * no Module itself (ADR 0031).
 */
export const mainViewOf = (
  modules: ReadonlyArray<WindowModule>,
  window: WindowServices,
): ComponentType<MainViewProps> | undefined =>
  modules.find((module) => module.mainView !== undefined)?.mainView?.(window);

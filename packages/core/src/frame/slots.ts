/**
 * The Slots of the interface: the named places in the frame that a Module fills. The
 * frame is handed its Modules as one list, the program's registering list, and names no
 * Module itself.
 */
import type { Atom } from "effect/reactivity";
import type { ComponentType } from "react";

import type { OpenSession, WindowClient } from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";

export interface MainViewProps {
  readonly open: OpenSession;
  /** The Harness that sending a message reaches, or null when the Host has none. */
  readonly harness: HarnessDescription | null;
}

/** What the Window offers a Module when it starts: its runtime, on which the Module makes its atoms. */
export interface WindowServices {
  readonly runtime: Atom.AtomRuntime<WindowClient>;
}

/** What a Module brings to the Window's interface. */
export interface WindowModule {
  readonly id: string;
  /**
   * Fills the Slot for the view in the main area, which shows the open Session. It is made
   * once, when the Window starts.
   */
  readonly mainView?: (window: WindowServices) => ComponentType<MainViewProps>;
}

/** The view that fills the main area: the first Module's that fills that Slot. */
export const mainViewOf = (
  modules: ReadonlyArray<WindowModule>,
  window: WindowServices,
): ComponentType<MainViewProps> | undefined =>
  modules.find((module) => module.mainView !== undefined)?.mainView?.(window);

/**
 * The Slots of the interface: the named places in the frame that a Module fills. The
 * frame is handed its Modules as one list, the program's registering list, and names no
 * Module itself.
 */
import type { ComponentType } from "react";

import type { OpenSession } from "../client.ts";

export interface MainViewProps {
  readonly open: OpenSession;
}

/** What a Module brings to the Window's interface. */
export interface WindowModule {
  readonly id: string;
  /** Fills the Slot for the view in the main area, which shows the open Session. */
  readonly mainView?: ComponentType<MainViewProps>;
}

/** The view that fills the main area: the first Module's that fills that Slot. */
export const mainViewOf = (
  modules: ReadonlyArray<WindowModule>,
): ComponentType<MainViewProps> | undefined =>
  modules.find((module) => module.mainView !== undefined)?.mainView;

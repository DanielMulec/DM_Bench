import type { WindowModule } from "@dm-bench/core/frame";

import { makeSessionView } from "./window/session-view.tsx";

/** The session view, the Module that fills the Slot for the view in the main area. */
export const sessionView: WindowModule = { id: "session-view", mainView: makeSessionView };

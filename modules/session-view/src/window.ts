import type { WindowModule } from "@dm-bench/core/frame";

import { makeSessionView } from "./window/session-view.tsx";

/**
 * The session view, a Module that fills the Slot for the view in the main area: one centred
 * column with the Session's items and the message box at the bottom.
 */
export const sessionView: WindowModule = { id: "session-view", mainView: makeSessionView };

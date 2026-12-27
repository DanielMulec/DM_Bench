import type { WindowModule } from "@dm-bench/core/frame";

import { makeSessionView } from "./window/session-view.tsx";

export const sessionView: WindowModule = { id: "session-view", mainView: makeSessionView };

import type { WindowModule } from "@dm-bench/core/frame";
import { sessionView } from "@dm-bench/session-view/window";

export const windowModules: ReadonlyArray<WindowModule> = [sessionView];

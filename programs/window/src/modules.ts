/**
 * The one list that registers the Modules of the Window's interface. The frame is handed
 * this list at start and names no Module itself.
 */
import type { WindowModule } from "@dm-bench/core/frame";

export const windowModules: ReadonlyArray<WindowModule> = [];

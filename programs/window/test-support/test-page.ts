import type { BrowserCommandContext } from "vite-plus/test/node";

/**
 * The page a test file runs on, named by its Vitest session. Files run side by side, and the browser
 * commands of all run in one process, so a file's end ends only what its own page started or made.
 */
export type TestPage = Pick<BrowserCommandContext, "sessionId">;

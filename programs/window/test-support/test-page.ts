import type { BrowserCommandContext } from "vite-plus/test/node";

/**
 * Test files run in parallel (https://vitest.dev/config/fileparallelism), so a file's end ends only
 * what its own page started or made.
 */
export type TestPage = Pick<BrowserCommandContext, "sessionId">;

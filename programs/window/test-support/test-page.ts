import type { BrowserCommandContext } from "vite-plus/test/node";

// Test files run in parallel: https://vitest.dev/config/fileparallelism
export type TestPage = Pick<BrowserCommandContext, "sessionId">;

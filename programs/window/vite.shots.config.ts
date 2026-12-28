import { defineConfig } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";
import type { BrowserCommandContext } from "vite-plus/test/node";

import {
  buildBeforeJourneys,
  hostCommands,
  testsHarnessEnvironment,
  windowPageForJourneys,
} from "./test-support/journeys.ts";

// No shot reads or writes the user's own files of a Harness (#81).
Object.assign(process.env, testsHarnessEnvironment);

const colourScheme = async ({ page }: BrowserCommandContext, scheme: "light" | "dark") => {
  await page.emulateMedia({ colorScheme: scheme });
};

/** The configuration of `pnpm shots`, apart from `pnpm check`'s: see `docs/agents/interface.md`. */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [windowPageForJourneys()],
  optimizeDeps: {
    include: ["effect", "effect/http", "effect/reactivity", "effect/rpc", "effect/socket"],
  },
  test: {
    name: "shots",
    include: ["shots/**/*.browser.test.ts"],
    globalSetup: [buildBeforeJourneys],
    testTimeout: 120_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ contextOptions: { timezoneId: "Asia/Tokyo" } }),
      viewport: { width: 1440, height: 900 },
      instances: [{ browser: "chromium" }],
      commands: { ...hostCommands, colourScheme },
    },
  },
});

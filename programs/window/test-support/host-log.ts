import type { TestContext } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import "./browser-commands.ts";

/** Prints what the test's Hosts logged once the test failed, its `afterEach` included. */
export const showHostLogOnFailure = ({ onTestFailed }: Pick<TestContext, "onTestFailed">) =>
  onTestFailed(async () => {
    const log = await commands.hostLog();
    if (log !== "") {
      // oxlint-disable-next-line effecttsgo/global-console -- Vitest prints it under the failed test
      console.error(`The last lines the test's Hosts logged:\n${log}`);
    }
  });

import type { TestContext } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import "./browser-commands.ts";

export const showHostLogOnFailure = ({
  onTestFailed,
  onTestFinished,
  task,
}: Pick<TestContext, "onTestFailed" | "onTestFinished" | "task">) => {
  onTestFailed(async () => {
    const log = await commands.hostLog();
    await commands.forgetHostLog();
    if (log !== "") {
      // oxlint-disable-next-line effecttsgo/global-console -- a Vitest hook, in which no Effect runs
      console.error(`The last lines the test's Hosts logged:\n${log}`);
    }
  });
  onTestFinished(async () => {
    if (task.result?.state !== "fail") {
      await commands.forgetHostLog();
    }
  });
};

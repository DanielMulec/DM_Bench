import { stdout } from "node:process";
import { inspect } from "node:util";

import { withinLimit } from "../launch-test/limits.ts";
import { runCommand } from "./command.ts";
import { faultsOn } from "./connection-faults.ts";
import { isDriveSnippet } from "./driving.ts";
import type { Driving } from "./driving.ts";
import { askHostOf } from "./host-client.ts";
import { openRunFolder } from "./run-folder.ts";
import { readSnippet } from "./snippet.ts";
import { attachToWindow, collectTroubles, photographer } from "./window.ts";

const snippetLimitMillis = 15 * 60_000;

const log = (...told: ReadonlyArray<unknown>) => {
  const words = told.map((each) =>
    typeof each === "string" ? each : inspect(each, { depth: 8, breakLength: 160 }),
  );
  stdout.write(`${words.join(" ")}\n`);
};

const usage = `drive.ts <run folder> <snippet.ts> [<argument>...]
Runs the snippet's default export, an async function of a Driving (scripts/qa/driving.ts), against the
Window of the run's Development Copy. Prints the page's errors and warnings after it.`;

await runCommand(usage, async ([folder, file, ...args]) => {
  if (folder === undefined || file === undefined) {
    return undefined;
  }
  const run = openRunFolder(folder);
  const snippet = await readSnippet(file, isDriveSnippet);
  const { browser, page } = await attachToWindow(run);
  const troubles = collectTroubles(page);
  const driving: Driving = {
    ...photographer(page, run.shots),
    page,
    browser,
    args,
    askHost: (asking) => askHostOf(page, asking),
    withFaults: () => faultsOn(page),
    log,
  };
  try {
    const running = snippet(driving).then(() => true);
    if ((await withinLimit(running, snippetLimitMillis)) === undefined) {
      throw new Error(`The snippet ran longer than ${snippetLimitMillis / 60_000} minutes.`);
    }
    return 0;
  } finally {
    for (const trouble of troubles) {
      log(trouble);
    }
    await withinLimit(browser.close(), 10_000);
  }
});

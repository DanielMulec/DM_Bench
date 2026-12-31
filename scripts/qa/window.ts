import { join } from "node:path";
import { chromium } from "playwright";
import type { Browser, Page, PageScreenshotOptions } from "playwright";

import { pollUntilFound } from "../launch-test/limits.ts";
import { portIn } from "./development-copy.ts";
import type { RunFolder } from "./run-folder.ts";

const attachLimitMillis = 30_000;

const windowPage = (browser: Browser): Page | undefined =>
  browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => page.url().startsWith("dm-bench://window/"));

/** Attaches to the Window of the run's Development Copy; closing the browser only detaches. */
export const attachToWindow = async (
  run: RunFolder,
): Promise<{ readonly browser: Browser; readonly page: Page }> => {
  const port = portIn(run.dataFolder);
  if (port === undefined) {
    throw new Error("The run's Data Folder names no debugging port: run scripts/qa/start.ts.");
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    timeout: attachLimitMillis,
  });
  try {
    const page = await pollUntilFound(
      () => windowPage(browser),
      attachLimitMillis,
      () => undefined,
    );
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
};

/** The errors and warnings the page tells from now on, each as one line. */
export const collectTroubles = (page: Pick<Page, "on">): ReadonlyArray<string> => {
  const troubles: Array<string> = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      troubles.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => troubles.push(`uncaught: ${error.message}`));
  return troubles;
};

/** The file of a screenshot; throws where the name would lead out of the folder. */
export const shotFile = (folder: string, name: string): string => {
  if (!/^[\w-][\w.-]*$/u.test(name)) {
    throw new Error(`A screenshot's name is letters, digits, "-", "_" and ".": "${name}".`);
  }
  return join(folder, `${name}.png`);
};

type ShotOptions = Omit<PageScreenshotOptions, "path">;

/**
 * Takes screenshots of the page into the run's folder and gives their paths: `shoot` one as the page
 * is, `shootBoth` a `<name>-light` and a `<name>-dark`, after which it follows the system again.
 */
export const photographer = (page: Pick<Page, "emulateMedia" | "screenshot">, folder: string) => {
  const shoot = async (name: string, options: ShotOptions = {}): Promise<string> => {
    const path = shotFile(folder, name);
    await page.screenshot({ animations: "disabled", ...options, path });
    return path;
  };
  const shootBoth = async (
    name: string,
    options: ShotOptions = {},
  ): Promise<ReadonlyArray<string>> => {
    const paths: Array<string> = [];
    try {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        paths.push(await shoot(`${name}-${scheme}`, options));
      }
    } finally {
      await page.emulateMedia({ colorScheme: null });
    }
    return paths;
  };
  return { shoot, shootBoth };
};

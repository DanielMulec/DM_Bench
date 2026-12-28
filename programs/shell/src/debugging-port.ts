import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const portLine = /^\d{1,5}$/u;

const portIn = (file: string): string | undefined => {
  let written: string;
  try {
    written = readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  const line = written.split("\n")[0]?.trim() ?? "";
  const port = Number(line);
  return portLine.test(line) && port >= 1 && port <= 65_535 ? line : undefined;
};

/**
 * The port Chromium names in its `DevToolsActivePort` file, which it can write after
 * `app.whenReady()` has fired: https://github.com/DanielMulec/DM_Bench/actions/runs/52343101753
 */
export const chromiumDebuggingPort = async (
  file: string,
  limits: { readonly totalMillis: number; readonly pollMillis: number } = {
    totalMillis: 5000,
    pollMillis: 25,
  },
): Promise<string> => {
  const deadline = performance.now() + limits.totalMillis;
  for (;;) {
    const port = portIn(file);
    if (port !== undefined) {
      return port;
    }
    if (performance.now() >= deadline) {
      throw new Error(
        `Chromium named no debugging port in ${file} within ${limits.totalMillis} milliseconds.`,
      );
    }
    await sleep(limits.pollMillis);
  }
};

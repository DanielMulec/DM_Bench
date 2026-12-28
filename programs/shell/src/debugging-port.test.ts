import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { chromiumDebuggingPort } from "./debugging-port.ts";

describe("Chromium's debugging port", () => {
  let folder = "";
  let file = "";

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dm-bench-debugging-port-"));
    file = join(folder, "DevToolsActivePort");
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("is the first line of the file Chromium wrote", async () => {
    writeFileSync(file, "53823\n/devtools/browser/15bdec76\n");

    await expect(chromiumDebuggingPort(file)).resolves.toBe("53823");
  });

  it("is waited for while the file is missing or holds no port yet", async () => {
    writeFileSync(file, "");
    const port = chromiumDebuggingPort(file, { totalMillis: 5000, pollMillis: 1 });
    writeFileSync(file, "53823\n");

    await expect(port).resolves.toBe("53823");
  });

  it("fails when no port is written within the limit", async () => {
    await expect(chromiumDebuggingPort(file, { totalMillis: 0, pollMillis: 1 })).rejects.toThrow(
      "Chromium named no debugging port",
    );
  });
});

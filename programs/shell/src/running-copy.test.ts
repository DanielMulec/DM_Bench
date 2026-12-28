import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { constants, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { processRunsIn } from "./running-copy.ts";

describe.runIf(process.platform === "darwin")("the look for a running copy on macOS", () => {
  let root = "";
  let child: ChildProcess | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dm-bench-running-copy-"));
  });

  afterEach(async () => {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      const ended = once(child, "exit");
      child.kill("SIGKILL");
      await ended;
    }
    child = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it("finds a process whose executable lies inside the folder, and none in a folder beside it", async () => {
    const copy = join(root, "DM Bench.app");
    const macOS = join(copy, "Contents/MacOS");
    mkdirSync(macOS, { recursive: true });
    mkdirSync(join(root, "DM Bench.app.old"));
    copyFileSync(process.execPath, join(macOS, "node"), constants.COPYFILE_FICLONE);
    child = spawn(join(macOS, "node"), ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
    await once(child, "spawn");

    await expect.poll(() => processRunsIn(copy)).toBe(true);
    expect(await processRunsIn(join(root, "DM Bench.app.old"))).toBe(false);
    expect(await processRunsIn(root)).toBe(true);
  });

  it("finds no process in a folder nothing runs in", async () => {
    expect(await processRunsIn(root)).toBe(false);
  });
});

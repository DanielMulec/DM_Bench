import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { runToEnd } from "./run-to-end.ts";

let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-run-test-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("a command that is run to its end", () => {
  it.each([Number.POSITIVE_INFINITY, Number.NaN, 0, -1, 2 ** 31])(
    "is not started with a limit of %d ms, which no timer can wait for",
    async (limitMillis) => {
      const ran = join(folder, "ran");

      await expect(runToEnd(["touch", ran], { limitMillis })).rejects.toThrow(/No timer can wait/u);

      expect(existsSync(ran)).toBe(false);
    },
  );

  it("may take the longest limit a timer has", async () => {
    expect(await runToEnd(["true"], { limitMillis: 2 ** 31 - 1 })).toBe(0);
  });
});

const runTests = (...args: ReadonlyArray<string>) => {
  const programs = join(folder, "programs");
  const extension = join(folder, ".pi/extensions/one");
  mkdirSync(programs, { recursive: true });
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(programs, "effect-tsgo"), '#!/bin/sh\necho "vitest: $*"\n', { mode: 0o755 });
  writeFileSync(join(extension, "one.test.ts"), 'console.log("the extension\'s tests");\n');
  return execFileSync(process.execPath, [join(import.meta.dirname, "run-tests.ts"), ...args], {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, PATH: `${programs}${delimiter}${process.env["PATH"] ?? ""}` },
    timeout: 20_000,
  });
};

describe("scripts/run-tests.ts", { timeout: 30_000 }, () => {
  it.each([
    [["--project=node"], "vitest: vp test run --project=node\n"],
    [["--", "scripts/a.test.ts", "-t", "name"], "vitest: vp test run scripts/a.test.ts -t name\n"],
  ])("runs Vitest alone where it is given %j", (args, told) => {
    expect(runTests(...args)).toBe(told);
  });

  it.each([[[]], [["--"]]])("runs the extensions' tests too where it is given %j", (args) => {
    const told = runTests(...args);

    expect(told).toContain("the extension's tests");
    expect(told).toContain("vitest: vp test run\n");
  });
});

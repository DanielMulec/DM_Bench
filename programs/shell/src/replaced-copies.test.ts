import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { forgetApp } from "./replaced-copies.ts";

describe.runIf(process.platform === "darwin")("forgetting an app in Launch Services", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dm-bench-forget-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("takes an app Launch Services does not know as forgotten", async () => {
    expect(await forgetApp(join(root, "gone/DM Bench.app"))).toBeUndefined();
  });
});

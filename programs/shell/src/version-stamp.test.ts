import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { commitOfStamp, isVersionStamp, versionOfPackage, versionStamp } from "./version-stamp.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";

describe("the version stamp", () => {
  it("is the version, the milliseconds since 1970 and the commit's first 12 characters", () => {
    const stamp = versionStamp({ version: "0.1.0", time: 1_766_938_000_123, commit });

    expect(stamp).toBe("0.1.0-local.1766938000123.0123456789ab");
    expect(isVersionStamp(stamp)).toBe(true);
    expect(commitOfStamp(stamp)).toBe("0123456789ab");
  });

  it("refuses a version that is not plain, a time that is no whole number and a short commit", () => {
    expect(() => versionStamp({ version: "0.1.0-beta", time: 1, commit })).toThrow(
      "0.1.0-beta is no version",
    );
    expect(() => versionStamp({ version: "0.1.0", time: 1.5, commit })).toThrow("1.5 is no time");
    expect(() => versionStamp({ version: "0.1.0", time: 1, commit: "0123456789ab" })).toThrow(
      "0123456789ab is no full commit hash",
    );
  });

  it("names no commit for a plain version", () => {
    expect(isVersionStamp("0.1.0")).toBe(false);
    expect(commitOfStamp("0.1.0")).toBeUndefined();
  });

  it("starts from the version a package's manifest names", () => {
    const folder = mkdtempSync(join(tmpdir(), "dm-bench-version-"));
    try {
      const manifest = join(folder, "package.json");
      writeFileSync(manifest, '{ "name": "dm-bench", "version": "0.1.0" }');
      expect(versionOfPackage(manifest)).toBe("0.1.0");
      writeFileSync(manifest, '{ "name": "dm-bench" }');
      expect(() => versionOfPackage(manifest)).toThrow("names no version");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

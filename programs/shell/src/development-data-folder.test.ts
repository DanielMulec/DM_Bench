import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { refusedDataFolder } from "./development-data-folder.ts";

let folder = "";
let home = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-development-data-folder-test-"));
  home = join(folder, "home");
  mkdirSync(home);
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const installedCopys = /names the Installed Copy's Data Folder/u;

describe("the Data Folder named for a Development Copy", () => {
  it("is refused when it is the Installed Copy's, also before that is there", () => {
    const installed = join(home, ".dmbench");

    expect(refusedDataFolder(installed, home)).toMatch(installedCopys);
    mkdirSync(installed);
    expect(refusedDataFolder(installed, home)).toMatch(installedCopys);
    expect(refusedDataFolder(join(installed, "inside"), home)).toMatch(installedCopys);
  });

  it("is refused when it is the Installed Copy's by another name", () => {
    const installed = join(home, ".dmbench");
    mkdirSync(installed);
    const toTheFolder = join(folder, "linked-data");
    symlinkSync(installed, toTheFolder);
    const toTheHome = join(folder, "linked-home");
    symlinkSync(home, toTheHome);

    for (const named of [
      `${installed}/`,
      `${home}/projects/../.dmbench`,
      `${home}//./.dmbench`,
      toTheFolder,
      join(toTheHome, ".dmbench"),
      join(toTheFolder, "inside"),
    ]) {
      expect(refusedDataFolder(named, home), named).toMatch(installedCopys);
    }
    expect(refusedDataFolder(installed, toTheHome)).toMatch(installedCopys);
  });

  it("is refused when it is no absolute path", () => {
    const named = relative(process.cwd(), join(home, ".dmbench"));

    expect(refusedDataFolder(named, home)).toMatch(/names no absolute path/u);
  });

  it("is taken when it is any other folder, there or not", () => {
    mkdirSync(join(home, ".dmbench"));
    const there = join(folder, "throwaway");
    mkdirSync(there);

    for (const named of [
      there,
      join(folder, "not/there/yet"),
      join(home, "checkout/.dmbench"),
      join(home, ".dmbench-of-a-test"),
    ]) {
      expect(refusedDataFolder(named, home), named).toBeUndefined();
    }
  });
});

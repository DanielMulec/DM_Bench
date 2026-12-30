import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, win32 } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { developmentDataFolder, withLinksFollowed } from "./development-data-folder.ts";

let folder = "";
let home = "";

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "dm-bench-development-data-folder-test-")));
  home = join(folder, "home");
  mkdirSync(home);
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const expectRefused = (named: string, ofHome = home) => {
  expect(() => developmentDataFolder(named, ofHome), named).toThrow(
    /names the Installed Copy's Data Folder/u,
  );
};

describe("the Data Folder named for a Development Copy", () => {
  it("is refused when it is the Installed Copy's, also before that is there", () => {
    const installed = join(home, ".dmbench");

    expectRefused(installed);
    expectRefused(join(installed, "inside"));
    mkdirSync(installed);
    expectRefused(installed);
    expectRefused(join(installed, "inside"));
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
      expectRefused(named);
    }
    expectRefused(installed, toTheHome);
  });

  it("is refused when a link before a `..` leads to the Installed Copy's, there or not", () => {
    const projects = join(home, "projects");
    mkdirSync(projects);
    const toTheProjects = join(folder, "linked-projects");
    symlinkSync(projects, toTheProjects);

    expectRefused(`${toTheProjects}/../.dmbench`);
    mkdirSync(join(home, ".dmbench"));
    expectRefused(`${toTheProjects}/../.dmbench`);
  });

  it("is refused when the Installed Copy's is a link to it, though it is not there", () => {
    const target = join(folder, "elsewhere/data");
    symlinkSync("../elsewhere/data", join(home, ".dmbench"));

    for (const named of [target, join(target, "inside"), join(home, ".dmbench")]) {
      expectRefused(named);
    }
  });

  it("is refused when it is no absolute path", () => {
    const named = relative(process.cwd(), join(home, ".dmbench"));

    expect(() => developmentDataFolder(named, home)).toThrow(/names no absolute path/u);
  });

  it("is refused when its links go in a circle", () => {
    const circle = join(folder, "circle");
    symlinkSync(circle, circle);

    expect(() => developmentDataFolder(circle, home)).toThrow(/too many links/u);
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
      expect(developmentDataFolder(named, home), named).toBe(named);
    }
  });

  it("is taken as the path without links that was checked", () => {
    const inside = join(folder, "throwaway/inside");
    mkdirSync(inside, { recursive: true });
    const link = join(folder, "link");
    symlinkSync(inside, link);

    expect(developmentDataFolder(`${link}/../data`, home)).toBe(join(folder, "throwaway/data"));
  });
});

const followedOnWindows = (path: string, links: Readonly<Record<string, string>> = {}) =>
  withLinksFollowed(path, win32, (at) => links[at]);

describe("a Windows path with its links followed", () => {
  it("keeps its drive or share, with either separator", () => {
    expect(followedOnWindows(String.raw`C:\work\data`)).toBe(String.raw`C:\work\data`);
    expect(followedOnWindows("C:/work/other/../data")).toBe(String.raw`C:\work\data`);
    expect(followedOnWindows(String.raw`\\server\share\data`)).toBe(
      String.raw`\\server\share\data`,
    );
  });

  it("goes on from the root an absolute link names, and from the link's folder otherwise", () => {
    expect(
      followedOnWindows(String.raw`C:\work\link\data`, {
        "C:\\work\\link": String.raw`D:\real\folder`,
      }),
    ).toBe(String.raw`D:\real\folder\data`);
    expect(
      followedOnWindows(String.raw`C:\work\link\..\data`, { "C:\\work\\link": "D:/real/folder" }),
    ).toBe(String.raw`D:\real\data`);
    expect(
      followedOnWindows(String.raw`C:\work\link\data`, { "C:\\work\\link": String.raw`\real` }),
    ).toBe(String.raw`C:\real\data`);
    expect(
      followedOnWindows(String.raw`C:\work\link\data`, { "C:\\work\\link": String.raw`..\real` }),
    ).toBe(String.raw`C:\real\data`);
  });
});

describe.runIf(process.platform === "darwin")(
  "the Data Folder named for a Development Copy on macOS",
  () => {
    it("is refused when it is the Installed Copy's in another letter case, before that is there", () => {
      expectRefused(join(home, ".DMBENCH"));
    });

    it("is refused when it is the Installed Copy's in another letter case", ({ skip }) => {
      const named = join(home, ".DMBENCH");
      mkdirSync(join(home, ".dmbench"));
      skip(!existsSync(named), "This volume tells letter cases apart.");

      expectRefused(named);
    });

    it("is refused when the Installed Copy's is a link to it in another Unicode form", () => {
      const composed = join(folder, "caf\u00E9");
      const decomposed = join(folder, "cafe\u0301");
      symlinkSync(composed, join(home, ".dmbench"));

      expectRefused(composed);
      expectRefused(decomposed);
      expectRefused(join(decomposed, "inside"));
    });

    it("is refused when it is the Installed Copy's by its path on the Data volume", () => {
      const named = join("/System/Volumes/Data", home, ".dmbench");

      expectRefused(named);
      mkdirSync(join(home, ".dmbench"));
      expectRefused(named);
    });
  },
);

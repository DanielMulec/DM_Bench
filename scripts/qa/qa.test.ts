import { harnessNames } from "@dm-bench/lint-rules/harness-names";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  builtLastIn,
  describeEnding,
  portIn,
  shellAndHostIn,
  shellNamedIn,
  shellSwitchesIn,
  startCommand,
  targetOf,
} from "./development-copy.ts";
import { isOfARun, isTemporaryOfARun, leftSince, machineStateNow } from "./machine.ts";
import { openRunFolder } from "./run-folder.ts";
import { collectTroubles, photographer, shotFile } from "./window.ts";

let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-qa-test-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const seen = (pid: number, command: string) => ({ pid, command, started: "Thu Jan 1 1970" });
const root = seen(1, "node development-copy.ts");
const shell = seen(2, "/x/Electron.app/Contents/MacOS/Electron /x/programs/shell");
const host = seen(3, "/x/Electron /x/programs/host/src/main.ts --port 0");

describe("a QA run's folder", () => {
  it("keeps the copy started last", () => {
    const run = openRunFolder(join(folder, "run"), folder);
    const before = run.started();

    run.noteStarted({ root, log: "a.log" });
    run.noteStarted({ root, log: "a.log", shell, host });

    expect(before).toBeUndefined();
    expect(openRunFolder(join(folder, "run"), folder).started()).toEqual({
      root,
      log: "a.log",
      shell,
      host,
    });
    expect(readdirSync(join(folder, "run")).toSorted()).toEqual([
      "data",
      "logs",
      "shots",
      "started.json",
    ]);
  });

  it("is refused at or in the Installed Copy's Data Folder, also through a link, with nothing made", () => {
    const installed = join(folder, ".dmbench");
    mkdirSync(installed);
    symlinkSync(installed, join(folder, "link"));
    mkdirSync(join(folder, "run"));
    symlinkSync(installed, join(folder, "run", "logs"));

    for (const named of [".dmbench", ".dmbench/qa", "link", "link/qa/deep", "run"]) {
      expect(() => openRunFolder(join(folder, named), folder), named).toThrow(/Installed Copy/u);
    }

    expect(readdirSync(installed)).toEqual([]);
    expect(readdirSync(join(folder, "run"))).toEqual(["logs"]);
  });

  it.runIf(process.platform === "darwin")(
    "is refused in the Installed Copy's Data Folder by another case, before either is there",
    () => {
      for (const named of [".DMBENCH", ".DmBench/qa"]) {
        expect(() => openRunFolder(join(folder, named), folder), named).toThrow(/Installed Copy/u);
      }

      expect(readdirSync(folder)).toEqual([]);
    },
  );

  it("notes its copy beside a link of its process's name, whose target stays as it is", () => {
    const run = openRunFolder(join(folder, "run"), folder);
    const theirs = join(folder, "theirs.json");
    writeFileSync(theirs, "theirs");
    symlinkSync(theirs, join(folder, "run", `.started.json.${process.pid}`));

    run.noteStarted({ root, log: "a.log" });

    expect(readFileSync(theirs, "utf8")).toBe("theirs");
    expect(run.started()).toEqual({ root, log: "a.log" });
  });

  it("is refused where a link in it leads to nothing, or its record is a link", () => {
    symlinkSync(join(folder, ".dmbench"), join(folder, "link"));
    mkdirSync(join(folder, "run"));
    symlinkSync(join(folder, "elsewhere.json"), join(folder, "run", "started.json"));

    expect(() => openRunFolder(join(folder, "link", "qa"), folder)).toThrow(/leads to nothing/u);
    expect(() => openRunFolder(join(folder, "run"), folder)).toThrow(/record is a link/u);
    expect(readdirSync(folder).toSorted()).toEqual(["link", "run"]);
  });
});

const built = () => "/built/DM Bench";

describe("a Development Copy for QA", () => {
  it("starts as pnpm dev does, or as it was built last where the Shell is given switches", () => {
    expect(startCommand("/run/data", [], built).slice(1)).toEqual([
      expect.stringMatching(/programs\/shell\/src\/development-copy\.ts$/u),
      "--data-folder=/run/data",
    ]);
    expect(startCommand("/run/data", ["--no-modules"], built)).toEqual([
      "/built/DM Bench",
      expect.stringMatching(/programs\/shell$/u),
      "--data-folder=/run/data",
      "--no-modules",
    ]);
  });

  it.each([
    "--data-folder=/elsewhere",
    "--data-folder",
    "elsewhere",
    "--visible",
    "--remote-debugging-port=1",
    "--no-modules=x",
  ])("is not started with %j, which could name another Data Folder or show the Window", (given) => {
    expect(() => shellSwitchesIn(["--no-modules", given])).toThrow(
      /Only --no-modules .*Data Folder is `data`/u,
    );
  });

  it("has no run folder made where it is given a switch that it does not take", () => {
    const { status, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "start.ts"), join(folder, "run"), "--visible"],
      { encoding: "utf8", timeout: 20_000 },
    );

    expect(stderr).toContain("Only --no-modules may follow the run folder");
    expect(status).toBe(1);
    expect(existsSync(join(folder, "run"))).toBe(false);
  });

  it("is, as built last, the newest that is not still being built", () => {
    const copyOf = (name: string, day: number) => {
      const file = join(folder, name, "DM Bench.app/Contents/MacOS/Electron");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
      utimesSync(file, day * 86_400, day * 86_400);
      return file;
    };
    copyOf("a.building-12", 4);
    expect(() => builtLastIn(folder)).toThrow(/No Development Copy is built yet/u);
    copyOf("a", 1);
    const newest = copyOf("b", 3);
    copyOf("c", 2);

    expect(builtLastIn(folder)).toBe(newest);
  });

  it("is found by its printed process and its debugging port", () => {
    writeFileSync(join(folder, "debugging-port"), "4711\n");

    expect(portIn(folder)).toBe(4711);
    expect(portIn(join(folder, "missing"))).toBeUndefined();
    writeFileSync(join(folder, "debugging-port"), "99999");
    expect(portIn(folder)).toBeUndefined();
    expect(
      shellNamedIn("built\nDM Bench Development Copy: Shell process 812, Data Folder /x, hidden\n"),
    ).toBe(812);
    expect(shellNamedIn("built\n")).toBeUndefined();
  });

  it("has its Shell quit, and its Shell or its Host killed", () => {
    const started = { root, log: "a.log", shell, host };
    const tree = [root, shell, host];

    expect(targetOf("quit", started, tree)).toBe(shell);
    expect(targetOf("quit", { root, log: "a.log" }, tree)).toBe(root);
    expect(targetOf("crash the Shell", started, tree)).toBe(shell);
    expect(targetOf("crash the Host", started, tree)).toBe(host);
  });

  it("has no process signalled but the ones noted, also not a later one of the same id", () => {
    const started = { root, log: "a.log", shell, host };
    const laterOfThatId = { ...shell, started: "Fri Jan 2 1970" };
    const namesTheHost = seen(5, `grep ${host.command}`);

    expect(targetOf("quit", started, [laterOfThatId, host])).toBeUndefined();
    expect(() => targetOf("crash the Shell", started, [laterOfThatId, host])).toThrow(
      /no process/u,
    );
    expect(() => targetOf("crash the Host", started, [root, shell, namesTheHost])).toThrow(
      /no process/u,
    );
  });

  it("has for its Host the one its Shell started, and is up only with both", () => {
    const row = (parent: number, each: typeof root) => ({ ...each, parent, zombie: false });
    const others = [row(3, seen(5, `grep ${host.command}`)), row(2, seen(6, "node main.ts"))];
    const rows = [row(0, root), row(1, shell), ...others];

    expect(shellAndHostIn([...rows, row(2, host)], 2)).toEqual({ shell, host });
    expect(shellAndHostIn(rows, 2)).toBeUndefined();
    expect(shellAndHostIn([row(2, host)], 2)).toBeUndefined();
    expect(shellAndHostIn([...rows, { ...row(2, host), zombie: true }], 2)).toBeUndefined();
  });

  it("says which processes outlived its end", () => {
    const told = describeEnding("quit", { signalled: 2, processes: 5, seconds: 30, left: [host] });

    expect(told).toContain("1 of the copy's 5 processes were left");
    expect(told).toContain(`left, and killed now: 3 ${host.command}`);
    expect(
      describeEnding("quit", { signalled: undefined, processes: 1, seconds: 1, left: [] }),
    ).toContain("nothing was signalled, as the Shell had ended");
  });
});

describe("the Window's screenshots and errors", () => {
  it("are named by letters, digits and dashes, inside the run's folder", () => {
    expect(shotFile("/shots", "settings-page.v2")).toBe("/shots/settings-page.v2.png");
    for (const name of ["", "../out", "a/b", ".hidden"]) {
      expect(() => shotFile("/shots", name), name).toThrow(/screenshot's name/u);
    }
  });

  it("are taken in Light and Dark, and the page follows the system again, also after a failure", async () => {
    const schemes: Array<unknown> = [];
    let fails = false;
    const page = {
      emulateMedia: async (media?: { colorScheme?: unknown }) => {
        schemes.push(media?.colorScheme);
      },
      screenshot: async () => {
        if (fails) {
          throw new Error("no page");
        }
        return Buffer.from("");
      },
    };
    const { shootBoth } = photographer(page, "/shots");

    const paths = await shootBoth("a");
    fails = true;
    await expect(shootBoth("b")).rejects.toThrow("no page");

    expect(paths).toEqual(["/shots/a-light.png", "/shots/a-dark.png"]);
    expect(schemes).toEqual(["light", "dark", null, "light", null]);
  });
});

describe("what a QA run leaves on the Mac", () => {
  it("is told by the processes and temporary names of a run", () => {
    expect(isOfARun(shell)).toBe(true);
    expect(isOfARun(host)).toBe(true);
    expect(isOfARun({ command: "/Applications/DM Bench.app/Contents/MacOS/DM Bench" })).toBe(true);
    expect(isOfARun({ command: "vim /x/programs/host/src/modules.ts" })).toBe(false);
    for (const name of harnessNames) {
      expect(isOfARun({ command: `/Users/someone/.local/bin/${name} --print` }), name).toBe(true);
      expect(isOfARun({ command: `grep ${name} notes.md` }), name).toBe(false);
    }
    expect(isTemporaryOfARun("dm-bench-live-work-a1")).toBe(true);
    expect(isTemporaryOfARun("dm-bench-check.lock")).toBe(false);
    expect(isTemporaryOfARun("com.apple.launchd")).toBe(false);
  });

  it("is each thing that came since the state before", async () => {
    const before = await machineStateNow();
    const known = Object.keys(before.temporary)[0] ?? "";
    const nothing = (await leftSince(before)).filter((line) => line.includes(folder));
    const own = (before.temporary[known] ?? []).filter((name) => !folder.endsWith(name));

    const left = await leftSince({ ...before, temporary: { [known]: own } });

    expect(nothing).toEqual([]);
    expect(left).toContain(`temporary: ${folder}`);
  });
});

describe("the page's troubles", () => {
  it("are its errors, its warnings and what it threw, in real Chromium", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const troubles = collectTroubles(page);
      const thrown = page.waitForEvent("pageerror");

      await page.addScriptTag({
        content: 'console.log("a"); console.warn("b"); console.error("c"); throw new Error("d");',
      });
      await thrown;

      expect(troubles).toEqual(["console warning: b", "console error: c", "uncaught: d"]);
    } finally {
      await browser.close();
    }
  }, 30_000);
});

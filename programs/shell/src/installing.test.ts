import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { labelOf, putCopy } from "../test-support/app-copies.ts";
import { installCopy } from "./installing.ts";
import type { InstallSteps } from "./installing.ts";
import { hiddenFolderName } from "./hidden-folder.ts";

const time = 1_766_938_000_000;

const failing = (reason: string) => () => {
  throw new Error(reason);
};

const git = (folder: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 30_000,
    killSignal: "SIGKILL",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();

/** Every name in a folder and below it, relative to it. */
const namesIn = (folder: string): ReadonlyArray<string> =>
  existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).toSorted() : [];

const packagedPath =
  /\/scratch\/dm-bench-installed-copy-[^/]+\/package\/DM Bench\.app\/Contents\/MacOS\/DM Bench$/u;

describe("the install script", () => {
  let root = "";
  let checkout = "";
  let installDir = "";
  let scratch = "";
  let commit = "";
  let version = "";
  let said: Array<string> = [];
  let hiddenNames: Array<string> = [];
  let ran: Array<string> = [];
  let stopReason: string | undefined;
  let running: Set<string> = new Set();
  let forgotten: Array<string> = [];

  const working: InstallSteps = {
    build: async (builtApp) => {
      ran.push(`build into ${builtApp}`);
    },
    package: async (_builtApp, stamp, output) => {
      ran.push(`package ${stamp}`);
      putCopy(join(output, "DM Bench.app"), stamp);
    },
    launchTest: async (executable) => {
      ran.push(`launch test ${executable}`);
    },
    checkCopy: async () => {
      ran.push("check copy");
    },
    copyRuns: async (app) => running.has(app),
    forget: async (app) => {
      forgotten.push(app);
      return undefined;
    },
  };

  const target = () => join(installDir, "DM Bench.app");
  const hidden = () => join(installDir, hiddenFolderName);
  const hiddenEntriesNow = () => (existsSync(hidden()) ? readdirSync(hidden()).toSorted() : []);

  const install = (steps: Partial<InstallSteps> = {}) =>
    installCopy({
      checkout,
      installDir,
      scratch,
      now: time,
      steps: { ...working, ...steps },
      stopReason: () => stopReason,
      say: (line) => {
        said.push(line);
        hiddenNames.push(...namesIn(join(installDir, hiddenFolderName)));
      },
    });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dm-bench-install-"));
    checkout = join(root, "checkout");
    installDir = join(root, "Applications");
    scratch = join(root, "scratch");
    mkdirSync(checkout);
    mkdirSync(installDir);
    mkdirSync(scratch);
    writeFileSync(join(installDir, "Other.app"), "another app");
    git(checkout, "init", "--quiet", "--initial-branch=main");
    git(checkout, "config", "user.email", "test@example.com");
    git(checkout, "config", "user.name", "Test");
    writeFileSync(join(checkout, "package.json"), '{ "name": "dm-bench", "version": "0.1.0" }\n');
    git(checkout, "add", ".");
    git(checkout, "commit", "--quiet", "-m", "First");
    commit = git(checkout, "rev-parse", "HEAD");
    version = `0.1.0-local.${time}.${commit.slice(0, 12)}`;
    said = [];
    hiddenNames = [];
    ran = [];
    stopReason = undefined;
    running = new Set();
    forgotten = [];
  });

  afterEach(() => {
    for (const folder of namesIn(scratch)) {
      chmodSync(join(scratch, folder), 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("builds, packages, tests and places a first copy under its version stamp", async () => {
    const outcome = await install();

    expect(outcome).toEqual({
      exitCode: 0,
      lastLine: `DM Bench ${version} is in place: ${join(installDir, "DM Bench.app")}.`,
    });
    expect(said[0]).toBe(`Building DM Bench ${version} from branch main at commit ${commit}.`);
    expect(ran).toHaveLength(4);
    expect(ran[0]).toMatch(/^build into .*\/scratch\/dm-bench-installed-copy-[^/]+\/app$/u);
    expect(ran[1]).toBe(`package ${version}`);
    expect(ran[2]).toMatch(packagedPath);
    expect(ran[3]).toBe("check copy");
    expect(namesIn(installDir)).toEqual([
      ".dm-bench",
      "DM Bench.app",
      "DM Bench.app/Contents",
      "DM Bench.app/Contents/Info.plist",
      "DM Bench.app/Contents/MacOS",
      "DM Bench.app/Contents/MacOS/DM Bench",
      "Other.app",
    ]);
    expect(namesIn(scratch)).toEqual([]);
  });

  it("names no entry of the hidden folder with .app at any step", async () => {
    await install();

    const entries = [...new Set(hiddenNames.map((name) => name.split("/")[0]))];
    expect(entries).toEqual([
      expect.stringMatching(/^new\.unfinished-/u),
      expect.stringMatching(/^new-/u),
    ]);
    expect(entries.filter((name) => name?.endsWith(".app"))).toEqual([]);
  });

  it("keeps what the hidden folder held before, on success and on failure", async () => {
    for (const name of ["new", "new.unfinished"]) {
      mkdirSync(join(installDir, hiddenFolderName, name, "kept"), { recursive: true });
    }
    const before = namesIn(installDir);

    await install({ checkCopy: async () => failing("the copy's signature is broken")() });
    expect(namesIn(installDir)).toEqual(before);

    expect((await install()).exitCode).toBe(0);
    expect(namesIn(join(installDir, hiddenFolderName))).toEqual([
      "new",
      "new.unfinished",
      "new.unfinished/kept",
      "new/kept",
    ]);
  });

  it("sets aside a copy that waited when it places a first copy, so that no quit swaps it in", async () => {
    putCopy(join(hidden(), "ready"), "waited");

    const outcome = await install();

    expect(outcome.exitCode).toBe(0);
    expect(labelOf(target())).toBe(version);
    expect(hiddenEntriesNow()).toEqual([]);
  });

  describe("refuses, and changes nothing, beside a folder by the copy's name that is no Installed Copy", () => {
    for (const [what, make] of [
      ["another app", () => putCopy(target(), "other", "com.example.other")],
      ["an empty folder", () => mkdirSync(target())],
    ] as const) {
      it(what, async () => {
        make();
        const before = namesIn(installDir);

        const outcome = await install();

        expect(outcome.exitCode).toBe(2);
        expect(outcome.lastLine).toContain("is no app with the bundle id dev.dm-bench.app");
        expect(namesIn(installDir)).toEqual(before);
      });
    }
  });

  describe("beside a copy that is there", () => {
    beforeEach(() => putCopy(target(), "old"));

    it("swaps at once when the copy does not run, and removes the replaced copy", async () => {
      const outcome = await install();

      expect(outcome).toEqual({
        exitCode: 0,
        lastLine: `DM Bench ${version} is in place: ${target()}, swapped in for the copy that was there.`,
      });
      expect(labelOf(target())).toBe(version);
      expect(hiddenEntriesNow()).toEqual([]);
      expect(forgotten).toEqual([
        expect.stringMatching(/\/package\/DM Bench\.app$/u),
        expect.stringMatching(/\/\.dm-bench\/replaced-[^/]+$/u),
      ]);
    });

    it("leaves the new copy waiting beside a running copy, which stays as it is", async () => {
      running.add(target());

      const outcome = await install();

      expect(outcome).toEqual({
        exitCode: 0,
        lastLine:
          `DM Bench ${version} waits beside the running copy in ${join(hidden(), "ready")}: ` +
          "quit DM Bench and open it again to use it.",
      });
      expect(labelOf(target())).toBe("old");
      expect(labelOf(join(hidden(), "ready"))).toBe(version);
      expect(hiddenEntriesNow()).toEqual(["ready"]);
    });

    it("replaces a new copy that still waits", async () => {
      running.add(target());
      putCopy(join(hidden(), "ready"), "waited");

      expect((await install()).exitCode).toBe(0);
      expect(labelOf(join(hidden(), "ready"))).toBe(version);
      expect(hiddenEntriesNow()).toEqual(["ready"]);
    });

    it("sets aside a copy that waited when it swaps at once, so that no quit swaps it in", async () => {
      putCopy(join(hidden(), "ready"), "waited");

      expect((await install()).exitCode).toBe(0);
      expect(labelOf(target())).toBe(version);
      expect(hiddenEntriesNow()).toEqual([]);
    });

    it("removes replaced copies once it has placed, but none a process runs in", async () => {
      putCopy(join(hidden(), "replaced-gone"), "gone");
      putCopy(join(hidden(), "replaced-running"), "running");
      running.add(join(hidden(), "replaced-running"));
      running.add(target());

      await install();

      expect(
        said.indexOf(`Removed the replaced copy ${join(hidden(), "replaced-gone")}.`),
      ).toBeGreaterThan(said.findIndex((line) => line.startsWith("The copy waits in")));
      expect(forgotten).toEqual([
        expect.stringMatching(/\/package\/DM Bench\.app$/u),
        join(hidden(), "replaced-gone"),
      ]);
      expect(hiddenEntriesNow()).toEqual(["ready", "replaced-running"]);
    });

    it("removes no replaced copy when placing fails", async () => {
      putCopy(join(hidden(), "replaced-earlier"), "earlier");
      putCopy(join(hidden(), "ready"), "waited");
      const before = namesIn(installDir);

      const outcome = await install({
        checkCopy: async () => failing("the signature is broken")(),
      });

      expect(outcome.lastLine.endsWith(`. ${installDir} is as it was.`)).toBe(true);
      expect(namesIn(installDir)).toEqual(before);
    });

    it("fails, and puts back the copy that waited, when the swap fails", async () => {
      putCopy(join(hidden(), "ready"), "waited");
      const before = namesIn(installDir);

      const outcome = await install({
        copyRuns: async () => {
          chmodSync(installDir, 0o500);
          return false;
        },
      });
      chmodSync(installDir, 0o700);

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("could not be moved aside");
      expect(labelOf(join(hidden(), "ready"))).toBe("waited");
      expect(namesIn(installDir)).toEqual(before);
    });

    it("fails, and changes nothing, when the copy that waited cannot be set aside", async () => {
      running.add(target());
      putCopy(join(hidden(), "ready"), "waited");

      const outcome = await install({
        copyRuns: async (app) => {
          chmodSync(hidden(), 0o500);
          return running.has(app);
        },
      });
      chmodSync(hidden(), 0o700);

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain(
        `failed at placing: the copy that waited in ${join(hidden(), "ready")} could not be set aside:`,
      );
      expect(labelOf(join(hidden(), "ready"))).toBe("waited");
      expect(labelOf(target())).toBe("old");
    });

    it("names no entry of the hidden folder with .app while it swaps or stages", async () => {
      putCopy(join(hidden(), "ready"), "waited");
      await install();
      running.add(target());
      await install();

      const entries = new Set(hiddenNames.map((name) => name.split("/")[0]));
      expect([...entries].filter((name) => name?.endsWith(".app"))).toEqual([]);
      expect([...entries].some((name) => name?.startsWith("replaced-"))).toBe(true);
    });

    it("fails at placing and leaves the old copy in place when it cannot be moved aside", async () => {
      const outcome = await install({
        checkCopy: async () => {
          chmodSync(installDir, 0o500);
        },
      });
      chmodSync(installDir, 0o700);

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toMatch(
        new RegExp(
          `failed at placing: the old copy stays as it was: ${target()} could not be moved aside: EACCES`,
          "u",
        ),
      );
      expect(labelOf(target())).toBe("old");
      expect(hiddenEntriesNow()).toEqual([]);
    });

    it("puts a reason of several lines from the look for a running copy on the one last line", async () => {
      const outcome = await install({
        copyRuns: async () => failing("ps ended with 1:\n  line one\n  line two\n")(),
      });

      expect(outcome.lastLine).toContain("failed at placing: ps ended with 1: line one line two.");
      expect(outcome.lastLine).not.toContain("\n");
    });

    it("fails when it cannot tell whether the copy runs, and changes nothing", async () => {
      const outcome = await install({ copyRuns: async () => failing("ps failed")() });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("failed at placing: ps failed.");
      expect(labelOf(target())).toBe("old");
      expect(hiddenEntriesNow()).toEqual([]);
    });
  });

  it("says when it builds a detached HEAD", async () => {
    git(checkout, "checkout", "--quiet", "--detach");

    await install();

    expect(said[0]).toContain(`from a detached HEAD at commit ${commit}.`);
  });

  describe("refuses uncommitted changes in tracked files", () => {
    it("in the working tree", async () => {
      writeFileSync(join(checkout, "package.json"), '{ "name": "dm-bench", "version": "0.2.0" }\n');

      const outcome = await install();

      expect(outcome.exitCode).toBe(2);
      expect(outcome.lastLine).toBe(
        `Not installed: the checkout ${checkout} has uncommitted changes in tracked files ` +
          "(package.json); commit them or set them aside, so that the version names the code that is built.",
      );
      expect(ran).toEqual([]);
    });

    it("in the index", async () => {
      writeFileSync(join(checkout, "staged.txt"), "staged");
      git(checkout, "add", "staged.txt");

      const outcome = await install();

      expect(outcome.exitCode).toBe(2);
      expect(outcome.lastLine).toContain("uncommitted changes in tracked files (staged.txt)");
      expect(ran).toEqual([]);
    });

    it("and not an untracked file", async () => {
      writeFileSync(join(checkout, "notes.txt"), "not tracked");

      expect((await install()).exitCode).toBe(0);
    });
  });

  describe("refuses, and changes nothing, when the install folder", () => {
    it("holds a link by the copy's name that leads nowhere", async () => {
      symlinkSync(join(root, "gone"), join(installDir, "DM Bench.app"));

      const outcome = await install();

      expect(outcome).toEqual({
        exitCode: 2,
        lastLine: `Not installed: ${join(installDir, "DM Bench.app")} is there and is no app with the bundle id dev.dm-bench.app; nothing was changed.`,
      });
      expect(ran).toEqual([]);
      expect(namesIn(installDir)).toEqual(["DM Bench.app", "Other.app"]);
    });

    it("is not there", async () => {
      installDir = join(root, "Nowhere");

      expect(await install()).toEqual({
        exitCode: 2,
        lastLine: `Not installed: the install folder ${installDir} is no folder named by an absolute path.`,
      });
    });

    for (const [where, folder] of [
      ["is the folder the install builds in", () => scratch],
      ["holds the folder the install builds in", () => root],
    ] as const) {
      it(where, async () => {
        installDir = folder();
        mkdirSync(installDir, { recursive: true });
        const before = namesIn(installDir);

        const outcome = await install();

        expect(outcome.exitCode).toBe(2);
        expect(outcome.lastLine).toContain("lie one inside the other");
        expect(namesIn(installDir)).toEqual(before);
      });
    }
  });

  it("refuses a folder to build in inside the install folder whose name starts with ..", async () => {
    scratch = join(installDir, "..scratch");
    mkdirSync(scratch);
    const before = namesIn(installDir);

    const outcome = await install();

    expect(outcome.exitCode).toBe(2);
    expect(outcome.lastLine).toContain("lie one inside the other");
    expect(namesIn(installDir)).toEqual(before);
  });

  it("places a copy into a folder beside the one it builds in", async () => {
    installDir = join(scratch, "Applications");
    mkdirSync(installDir);

    expect((await install()).exitCode).toBe(0);
    expect(namesIn(scratch).filter((name) => name.startsWith("dm-bench-installed-copy-"))).toEqual(
      [],
    );
  });

  it("stamps the checkout's own commit whatever repository the environment names to Git", async () => {
    const other = join(root, "other");
    mkdirSync(other);
    git(other, "init", "--quiet");
    git(other, "config", "user.email", "test@example.com");
    git(other, "config", "user.name", "Test");
    git(other, "commit", "--quiet", "--allow-empty", "-m", "Other");
    const saved = { dir: process.env["GIT_DIR"], tree: process.env["GIT_WORK_TREE"] };
    process.env["GIT_DIR"] = join(other, ".git");
    process.env["GIT_WORK_TREE"] = other;
    try {
      await install();
    } finally {
      for (const [name, value] of [
        ["GIT_DIR", saved.dir],
        ["GIT_WORK_TREE", saved.tree],
      ] as const) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }

    expect(said[0]).toContain(`at commit ${commit}.`);
  });

  it("puts a reason of several lines on the one last line", async () => {
    const outcome = await install({
      launchTest: async () => failing("the app did not start:\n  line one\n  line two\n")(),
    });

    expect(outcome.lastLine).toContain(
      "failed at the launch test on the packaged app: the app did not start: line one line two.",
    );
    expect(outcome.lastLine).not.toContain("\n");
  });

  it("names what it could not remove instead of saying the install folder is as it was", async () => {
    const outcome = await install({
      checkCopy: async (copy) => {
        chmodSync(dirname(copy), 0o500);
        throw new Error("the copy's signature is broken");
      },
    });

    chmodSync(join(installDir, hiddenFolderName), 0o700);
    expect(outcome.exitCode).toBe(1);
    expect(outcome.lastLine).toMatch(
      /failed at placing: the copy's signature is broken\. .*\/\.dm-bench\/new\.unfinished-[^/,]+, .*\/\.dm-bench could not be removed from /u,
    );
  });

  describe("fails a step, says which and why, and leaves the install folder as it was", () => {
    const cases: ReadonlyArray<{
      readonly at: string;
      readonly steps: Partial<InstallSteps>;
      readonly reason: RegExp;
    }> = [
      {
        at: "building",
        steps: { build: async () => failing("the build broke")() },
        reason: /the build broke/u,
      },
      {
        at: "packaging",
        steps: { package: async () => failing("electron-builder broke")() },
        reason: /electron-builder broke/u,
      },
      {
        at: "packaging",
        steps: { package: async () => undefined },
        reason: /no app at .*\/package\/DM Bench\.app/u,
      },
      {
        at: "the launch test on the packaged app",
        steps: { launchTest: async () => failing("the app did not start")() },
        reason: /the app did not start/u,
      },
      {
        at: "placing",
        steps: { checkCopy: async () => failing("the copy's signature is broken")() },
        reason: /the copy's signature is broken/u,
      },
    ];

    for (const { at, reason, steps } of cases) {
      it(`at ${at}: ${reason.source}`, async () => {
        const before = namesIn(installDir);

        const outcome = await install(steps);

        expect(outcome.exitCode).toBe(1);
        expect(outcome.lastLine).toMatch(
          new RegExp(`^Not installed: DM Bench ${version} failed at ${at}: ${reason.source}`, "u"),
        );
        expect(outcome.lastLine.endsWith(`. ${installDir} is as it was.`)).toBe(true);
        expect(namesIn(installDir)).toEqual(before);
        expect(namesIn(scratch)).toEqual([]);
      });
    }

    it("at placing, when the install was asked to stop, before the copy is moved into place", async () => {
      const before = namesIn(installDir);

      const outcome = await install({
        checkCopy: async () => {
          stopReason = "stopped by SIGINT";
        },
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("failed at placing: stopped by SIGINT.");
      expect(namesIn(installDir)).toEqual(before);
    });

    it("at placing, when the hidden folder is a link", async () => {
      mkdirSync(join(root, "elsewhere"));
      symlinkSync(join(root, "elsewhere"), join(installDir, hiddenFolderName));
      const before = namesIn(installDir);

      const outcome = await install();

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain(
        `failed at placing: ${join(installDir, hiddenFolderName)} is no folder.`,
      );
      expect(namesIn(installDir)).toEqual(before);
      expect(namesIn(join(root, "elsewhere"))).toEqual([]);
    });

    it("at building, when the checkout moved to another commit during it", async () => {
      const outcome = await install({
        build: async () => {
          git(checkout, "commit", "--quiet", "--allow-empty", "-m", "Second");
        },
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain(
        `failed at building: the checkout moved to commit ${git(checkout, "rev-parse", "HEAD")} during the build`,
      );
    });

    it("at placing, when a file by the copy's name appeared in the install folder before it", async () => {
      const outcome = await install({
        launchTest: async () => {
          writeFileSync(join(installDir, "DM Bench.app"), "someone else's");
        },
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("failed at placing:");
      expect(namesIn(installDir)).toEqual(["DM Bench.app", "Other.app"]);
    });

    it("at placing, when something took the copy's name while it was copied", async () => {
      const outcome = await install({
        checkCopy: async () => {
          writeFileSync(join(installDir, "DM Bench.app"), "someone else's");
        },
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("failed at placing:");
      expect(namesIn(installDir)).toEqual(["DM Bench.app", "Other.app"]);
    });
  });

  it("says what it could not clean up, and still reports the copy in place", async () => {
    const outcome = await install({
      package: async (builtApp, stamp, output) => {
        await working.package(builtApp, stamp, output);
        writeFileSync(join(dirname(output), "left"), "");
        chmodSync(dirname(output), 0o500);
      },
    });

    expect(outcome.exitCode).toBe(0);
    expect(said.at(-1)).toMatch(/^Could not remove .*dm-bench-installed-copy-/u);
  });
});

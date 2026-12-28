import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { installCopy } from "./installing.ts";
import type { InstallSteps } from "./installing.ts";
import { hiddenFolderName } from "./placing.ts";

const time = 1_766_938_000_000;

const failing = (reason: string) => () => {
  throw new Error(reason);
};

const git = (folder: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

/** Every name in a folder and below it, relative to it. */
const namesIn = (folder: string): ReadonlyArray<string> =>
  existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String).toSorted() : [];

describe("the install script", () => {
  let root = "";
  let checkout = "";
  let installDir = "";
  let commit = "";
  let said: Array<string> = [];
  let hiddenNames: Array<string> = [];
  let ran: Array<string> = [];

  const packagedApp = () => join(checkout, "dist/installed-copy/DM Bench.app");

  const working: InstallSteps = {
    build: async () => {
      ran.push("build");
    },
    package: async (version, output) => {
      ran.push(`package ${version}`);
      const macOS = join(output, "DM Bench.app/Contents/MacOS");
      mkdirSync(macOS, { recursive: true });
      writeFileSync(join(macOS, "DM Bench"), version);
    },
    launchTest: async (executable) => {
      ran.push(`launch test ${executable}`);
    },
    checkCopy: () => {
      ran.push("check copy");
    },
  };

  const install = (steps: Partial<InstallSteps> = {}) =>
    installCopy({
      checkout,
      installDir,
      now: time,
      steps: { ...working, ...steps },
      say: (line) => {
        said.push(line);
        hiddenNames.push(...namesIn(join(installDir, hiddenFolderName)));
      },
    });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dm-bench-install-"));
    checkout = join(root, "checkout");
    installDir = join(root, "Applications");
    mkdirSync(checkout);
    mkdirSync(installDir);
    writeFileSync(join(installDir, "Other.app"), "another app");
    git(checkout, "init", "--quiet", "--initial-branch=main");
    git(checkout, "config", "user.email", "test@example.com");
    git(checkout, "config", "user.name", "Test");
    writeFileSync(join(checkout, "package.json"), '{ "name": "dm-bench", "version": "0.1.0" }\n');
    writeFileSync(join(checkout, ".gitignore"), "dist/\n");
    git(checkout, "add", ".");
    git(checkout, "commit", "--quiet", "-m", "First");
    commit = git(checkout, "rev-parse", "HEAD");
    said = [];
    hiddenNames = [];
    ran = [];
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("builds, packages, tests and places a first copy under its version stamp", async () => {
    const version = `0.1.0-local.${time}.${commit.slice(0, 12)}`;

    const outcome = await install();

    expect(outcome).toEqual({
      exitCode: 0,
      lastLine: `DM Bench ${version} is in place: ${join(installDir, "DM Bench.app")}.`,
    });
    expect(said[0]).toBe(`Building DM Bench ${version} from branch main at commit ${commit}.`);
    expect(ran).toEqual([
      "build",
      `package ${version}`,
      `launch test ${join(packagedApp(), "Contents/MacOS/DM Bench")}`,
      "check copy",
    ]);
    expect(namesIn(installDir)).toEqual([
      ".dm-bench",
      "DM Bench.app",
      "DM Bench.app/Contents",
      "DM Bench.app/Contents/MacOS",
      "DM Bench.app/Contents/MacOS/DM Bench",
      "Other.app",
    ]);
    expect(existsSync(join(checkout, "dist/installed-copy"))).toBe(false);
  });

  it("names no entry of the hidden folder with .app at any step", async () => {
    await install();

    expect(hiddenNames).toContain("new.unfinished/Contents/MacOS/DM Bench");
    expect(hiddenNames).toContain("new/Contents/MacOS/DM Bench");
    expect(hiddenNames.filter((name) => /\.app(?:\/|$)/u.test(name))).toEqual([]);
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

  it("refuses when the install folder holds a copy, and changes nothing", async () => {
    mkdirSync(join(installDir, "DM Bench.app/Contents"), { recursive: true });
    const before = namesIn(installDir);

    const outcome = await install();

    expect(outcome).toEqual({
      exitCode: 2,
      lastLine:
        `Not installed: ${join(installDir, "DM Bench.app")} is there already, and this script ` +
        "places a first copy only; nothing was changed.",
    });
    expect(ran).toEqual([]);
    expect(namesIn(installDir)).toEqual(before);
  });

  it("refuses an install folder that is not there", async () => {
    installDir = join(root, "Nowhere");

    const outcome = await install();

    expect(outcome).toEqual({
      exitCode: 2,
      lastLine: `Not installed: the install folder ${installDir} is no folder named by an absolute path.`,
    });
  });

  describe("fails a step, says which and why, and leaves the install folder as it was", () => {
    const cases: ReadonlyArray<{
      readonly at: string;
      readonly steps: Partial<InstallSteps>;
      readonly reason: string;
    }> = [
      {
        at: "building",
        steps: { build: async () => failing("the build broke")() },
        reason: "the build broke",
      },
      {
        at: "packaging",
        steps: { package: async () => failing("electron-builder broke")() },
        reason: "electron-builder broke",
      },
      {
        at: "packaging",
        steps: { package: async () => undefined },
        reason: "no app at <packaged>",
      },
      {
        at: "the launch test on the packaged app",
        steps: { launchTest: async () => failing("the app did not start")() },
        reason: "the app did not start",
      },
      {
        at: "placing",
        steps: { checkCopy: failing("the copy's signature is broken") },
        reason: "the copy's signature is broken",
      },
    ];

    for (const { at, reason, steps } of cases) {
      it(`at ${at}: ${reason}`, async () => {
        const before = namesIn(installDir);
        const version = `0.1.0-local.${time}.${commit.slice(0, 12)}`;

        const outcome = await install(steps);

        expect(outcome).toEqual({
          exitCode: 1,
          lastLine:
            `Not installed: DM Bench ${version} failed at ${at}: ` +
            `${reason.replace("<packaged>", packagedApp())}. ${installDir} is as it was.`,
        });
        expect(namesIn(installDir)).toEqual(before);
        expect(existsSync(join(checkout, "dist/installed-copy"))).toBe(false);
      });
    }

    it("at the build, when the checkout moved to another commit during it", async () => {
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

    it("at placing, when a copy appeared in the install folder during the build", async () => {
      const outcome = await install({
        launchTest: async () => {
          mkdirSync(join(installDir, "DM Bench.app"));
        },
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.lastLine).toContain("failed at placing:");
      expect(namesIn(installDir)).toEqual(["DM Bench.app", "Other.app"]);
    });
  });
});

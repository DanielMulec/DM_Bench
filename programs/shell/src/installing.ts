import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import { installedApp } from "./installed-app.ts";
import { assertNoCopyIn, placeFirstCopy } from "./placing.ts";
import { versionOfPackage, versionStamp } from "./version-stamp.ts";

/** The steps of an install that start programs of their own. */
export interface InstallSteps {
  /** Builds the checkout into the folder for the built app. */
  readonly build: (builtApp: string) => Promise<void>;
  /** Packages the built app as `DM Bench.app` into the output folder, under the version. */
  readonly package: (builtApp: string, version: string, output: string) => Promise<void>;
  /** Starts the executable on prepared data and fails when the app does not work. */
  readonly launchTest: (executable: string) => Promise<void>;
  /** Fails when a copy of the packaged app is not what was packaged. */
  readonly checkCopy: (copy: string) => void;
}

export interface InstallRequest {
  readonly checkout: string;
  readonly installDir: string;
  /** The folder in which the install makes a folder of its own to build and package in. */
  readonly scratch: string;
  /** Milliseconds since 1970, for the version stamp. */
  readonly now: number;
  readonly steps: InstallSteps;
  /** Why the install was asked to stop, once it was; no copy is moved into place after that. */
  readonly stopReason: () => string | undefined;
  /** Writes one line of what the install does. */
  readonly say: (line: string) => void;
}

export interface InstallOutcome {
  /** 0 when the copy is in place, 1 when a step failed, 2 when the install was refused. */
  readonly exitCode: 0 | 1 | 2;
  /** The last line to print: what happened, with the version, or why nothing was installed. */
  readonly lastLine: string;
}

const gitLimitMillis = 30_000;
const fullCommit = /^[0-9a-f]{40}$/u;

const git = (checkout: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", ["-C", checkout, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: gitLimitMillis,
    killSignal: "SIGKILL",
  }).trim();

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const refused = (reason: string): InstallOutcome => ({
  exitCode: 2,
  lastLine: `Not installed: ${reason}.`,
});

const checkoutToBuild = (
  checkout: string,
): { readonly source: string; readonly commit: string } => {
  const files = [
    ...new Set(
      [
        ["diff", "--name-only", "--cached"],
        ["diff", "--name-only"],
      ]
        .flatMap((args) => git(checkout, args).split("\n"))
        .filter((file) => file !== ""),
    ),
  ];
  if (files.length > 0) {
    throw new Error(
      `the checkout ${checkout} has uncommitted changes in tracked files (${files.join(", ")}); ` +
        "commit them or set them aside, so that the version names the code that is built",
    );
  }
  const branch = git(checkout, ["branch", "--show-current"]);
  const commit = git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (branch.includes("\n") || !fullCommit.test(commit)) {
    throw new Error(`Git named the branch ${JSON.stringify(branch)} and the commit ${commit}`);
  }
  return { source: branch === "" ? "a detached HEAD" : `branch ${branch}`, commit };
};

const isWithin = (path: string, folder: string): boolean => {
  const fromFolder = relative(folder, path);
  return !fromFolder.startsWith("..") && !isAbsolute(fromFolder);
};

const checkInstallDir = (installDir: string, scratch: string): void => {
  if (!isAbsolute(installDir) || !existsSync(installDir) || !statSync(installDir).isDirectory()) {
    throw new Error(`the install folder ${installDir} is no folder named by an absolute path`);
  }
  const install = realpathSync(installDir);
  const scratchFolder = realpathSync(scratch);
  if (isWithin(scratchFolder, install) || isWithin(install, scratchFolder)) {
    throw new Error(
      `the install folder ${installDir} and the folder ${scratch} the install builds in ` +
        "lie one inside the other",
    );
  }
  assertNoCopyIn(installDir);
};

const removeRunFolder = (runFolder: string, say: (line: string) => void): void => {
  try {
    rmSync(runFolder, { recursive: true, force: true });
  } catch (error) {
    say(`Could not remove ${runFolder}: ${reasonOf(error)}`);
  }
};

/** A step that fails ends the install with the install folder as it was. */
export const installCopy = async (request: InstallRequest): Promise<InstallOutcome> => {
  const { checkout, installDir, say, scratch, steps, stopReason } = request;
  let version: string;
  let commit: string;
  let runFolder: string;
  try {
    checkInstallDir(installDir, scratch);
    const buildSource = checkoutToBuild(checkout);
    commit = buildSource.commit;
    version = versionStamp({
      version: versionOfPackage(join(checkout, "package.json")),
      time: request.now,
      commit,
    });
    runFolder = mkdtempSync(join(scratch, "dm-bench-installed-copy-"));
    say(`Building DM Bench ${version} from ${buildSource.source} at commit ${commit}.`);
  } catch (error) {
    return refused(reasonOf(error));
  }

  const builtApp = join(runFolder, "app");
  const output = join(runFolder, "package");
  const packaged = join(output, installedApp.folder);
  let current = "building";
  let outcome: InstallOutcome;
  try {
    await steps.build(builtApp);
    const checkoutAfterBuild = checkoutToBuild(checkout);
    if (checkoutAfterBuild.commit !== commit) {
      throw new Error(`the checkout moved to commit ${checkoutAfterBuild.commit} during the build`);
    }
    current = "packaging";
    await steps.package(builtApp, version, output);
    if (!existsSync(packaged)) {
      throw new Error(`no app at ${packaged}`);
    }
    current = "the launch test on the packaged app";
    await steps.launchTest(join(packaged, "Contents/MacOS", installedApp.name));
    current = "placing";
    checkInstallDir(installDir, scratch);
    const placed = placeFirstCopy({
      packaged,
      installDir,
      checkCopy: steps.checkCopy,
      stopReason,
      say,
    });
    outcome = { exitCode: 0, lastLine: `DM Bench ${version} is in place: ${placed}.` };
  } catch (error) {
    outcome = {
      exitCode: 1,
      lastLine:
        `Not installed: DM Bench ${version} failed at ${current}: ${reasonOf(error)}. ` +
        `${installDir} is as it was.`,
    };
  }
  removeRunFolder(runFolder, say);
  return outcome;
};

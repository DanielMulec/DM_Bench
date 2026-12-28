import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { installedApp } from "./installed-app.ts";
import { assertPlaceableIn, placeCopy } from "./placing.ts";
import type { Placing, PlacingSteps } from "./placing.ts";
import { versionOfPackage, versionStamp } from "./version-stamp.ts";

/** The steps of an install that start programs of their own. */
export interface InstallSteps extends PlacingSteps {
  readonly build: (builtApp: string) => Promise<void>;
  /** Packages the built app as `DM Bench.app` into the output folder, under the version. */
  readonly package: (builtApp: string, version: string, output: string) => Promise<void>;
  /** Starts the executable on prepared data and fails when the app does not work. */
  readonly launchTest: (executable: string) => Promise<void>;
}

export interface InstallRequest {
  readonly checkout: string;
  readonly installDir: string;
  /** The folder in which the install makes a folder of its own to build and package in. */
  readonly scratch: string;
  /** Milliseconds since 1970, for the version stamp. */
  readonly now: number;
  readonly steps: InstallSteps;
  /** No copy is moved into place once this names a reason. */
  readonly stopReason: () => string | undefined;
  readonly say: (line: string) => void;
}

export interface InstallOutcome {
  /** 0 when the copy is in place or waits, 1 when a step failed, 2 when the install was refused. */
  readonly exitCode: 0 | 1 | 2;
  /** The last line to print: what happened, with the version, or why nothing was installed. */
  readonly lastLine: string;
}

const gitLimitMillis = 30_000;
const fullCommit = /^[0-9a-f]{40}$/u;

// `GIT_DIR`, `GIT_WORK_TREE` and the like would name another repository than `-C` does:
// https://git-scm.com/docs/git#_environment_variables
const environmentForGit = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

const git = (checkout: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", ["-C", checkout, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: gitLimitMillis,
    killSignal: "SIGKILL",
    env: environmentForGit(),
  }).trim();

const oneLine = (text: string): string => text.replaceAll(/\s*[\r\n]+\s*/gu, " ").trim();

const reasonOf = (error: unknown): string =>
  oneLine(error instanceof Error ? error.message : String(error));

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
  const fromFolder = relative(realpathSync(folder), realpathSync(path));
  return fromFolder === "" || (!isAbsolute(fromFolder) && fromFolder.split(sep)[0] !== "..");
};

const overlapOf = (installDir: string, folder: string): Error =>
  new Error(
    `the install folder ${installDir} and the folder ${folder} the install builds in ` +
      "lie one inside the other",
  );

const refuseOverlap = (installDir: string, folder: string): void => {
  if (isWithin(folder, installDir) || isWithin(installDir, folder)) {
    throw overlapOf(installDir, folder);
  }
};

const checkInstallDir = (installDir: string): void => {
  if (!isAbsolute(installDir) || !existsSync(installDir) || !statSync(installDir).isDirectory()) {
    throw new Error(`the install folder ${installDir} is no folder named by an absolute path`);
  }
  assertPlaceableIn(installDir);
};

const lastLineOf = (version: string, placing: Exclude<Placing, { _tag: "Failed" }>): string => {
  switch (placing._tag) {
    case "Placed":
      return `DM Bench ${version} is in place: ${placing.app}.`;
    case "Swapped":
      return `DM Bench ${version} is in place: ${placing.app}, swapped in for the copy that was there.`;
    case "Staged":
      return (
        `DM Bench ${version} waits beside the running copy in ${placing.ready}: ` +
        "quit DM Bench and open it again to use it."
      );
  }
};

const removeRunFolder = (runFolder: string, say: (line: string) => void): void => {
  try {
    rmSync(runFolder, { recursive: true, force: true });
  } catch (error) {
    try {
      say(`Could not remove ${runFolder}: ${reasonOf(error)}`);
    } catch {
      return;
    }
  }
};

/** A step that fails ends the install with the install folder as it was. */
export const installCopy = async (request: InstallRequest): Promise<InstallOutcome> => {
  const { checkout, installDir, say, scratch, steps, stopReason } = request;
  let version: string;
  let commit: string;
  let runFolder: string;
  try {
    checkInstallDir(installDir);
    if (isWithin(scratch, installDir)) {
      throw overlapOf(installDir, scratch);
    }
    const buildSource = checkoutToBuild(checkout);
    commit = buildSource.commit;
    version = versionStamp({
      version: versionOfPackage(join(checkout, "package.json")),
      time: request.now,
      commit,
    });
    say(`Building DM Bench ${version} from ${buildSource.source} at commit ${commit}.`);
    runFolder = mkdtempSync(join(scratch, "dm-bench-installed-copy-"));
  } catch (error) {
    return refused(reasonOf(error));
  }

  const builtApp = join(runFolder, "app");
  const output = join(runFolder, "package");
  const packaged = join(output, installedApp.folder);
  let current = "building";
  const failedAt = (
    step: string,
    reason: string,
    left: ReadonlyArray<string>,
    stranded = false,
  ): InstallOutcome => {
    const leftText =
      left.length === 0 ? "" : ` ${left.join(", ")} could not be removed from ${installDir}.`;
    return {
      exitCode: 1,
      lastLine:
        `Not installed: DM Bench ${version} failed at ${step}: ${oneLine(reason)}.` +
        (stranded || left.length > 0 ? leftText : ` ${installDir} is as it was.`),
    };
  };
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
    checkInstallDir(installDir);
    refuseOverlap(installDir, runFolder);
    const placing = await placeCopy({ packaged, installDir, steps, stopReason, say });
    outcome =
      placing._tag === "Failed"
        ? failedAt(current, placing.failure, placing.left, placing.stranded)
        : { exitCode: 0, lastLine: lastLineOf(version, placing) };
  } catch (error) {
    outcome = failedAt(current, reasonOf(error), []);
  }
  if (existsSync(packaged)) {
    const forgetting = await steps.forget(packaged);
    if (forgetting !== undefined) {
      say(forgetting);
    }
  }
  removeRunFolder(runFolder, say);
  return outcome;
};

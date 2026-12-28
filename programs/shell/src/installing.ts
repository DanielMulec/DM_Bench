import { execFileSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { installedApp } from "./installed-app.ts";
import { placeFirstCopy } from "./placing.ts";
import { versionOfPackage, versionStamp } from "./version-stamp.ts";

/** The steps of an install that start programs of their own. */
export interface InstallSteps {
  /** Builds the checkout into `dist/app`. */
  readonly build: () => Promise<void>;
  /** Packages the built app as `DM Bench.app` into the output folder, under the version. */
  readonly package: (version: string, output: string) => Promise<void>;
  /** Starts the executable on prepared data and fails when the app does not work. */
  readonly launchTest: (executable: string) => Promise<void>;
  /** Fails when a copy of the packaged app is not what was packaged. */
  readonly checkCopy: (copy: string) => void;
}

export interface InstallRequest {
  readonly checkout: string;
  readonly installDir: string;
  /** Milliseconds since 1970, for the version stamp. */
  readonly now: number;
  readonly steps: InstallSteps;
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
  return {
    source: branch === "" ? "a detached HEAD" : `branch ${branch}`,
    commit: git(checkout, ["rev-parse", "HEAD"]),
  };
};

const checkInstallDir = (installDir: string): void => {
  if (!isAbsolute(installDir) || !existsSync(installDir) || !statSync(installDir).isDirectory()) {
    throw new Error(`the install folder ${installDir} is no folder named by an absolute path`);
  }
  const target = join(installDir, installedApp.folder);
  if (existsSync(target)) {
    throw new Error(
      `${target} is there already, and this script places a first copy only; nothing was changed`,
    );
  }
};

/**
 * Builds the checkout at its `HEAD`, packages it, runs the launch test on the packaged app and
 * places it in the install folder. A step that fails ends the install with the install folder as
 * it was.
 */
export const installCopy = async (request: InstallRequest): Promise<InstallOutcome> => {
  const { checkout, installDir, say, steps } = request;
  let version: string;
  let commit: string;
  try {
    checkInstallDir(installDir);
    const read = checkoutToBuild(checkout);
    commit = read.commit;
    version = versionStamp({
      version: versionOfPackage(join(checkout, "package.json")),
      time: request.now,
      commit,
    });
    say(`Building DM Bench ${version} from ${read.source} at commit ${commit}.`);
  } catch (error) {
    return refused(reasonOf(error));
  }

  const output = join(checkout, "dist/installed-copy");
  const packaged = join(output, installedApp.folder);
  let current = "building";
  try {
    await steps.build();
    const after = checkoutToBuild(checkout);
    if (after.commit !== commit) {
      throw new Error(`the checkout moved to commit ${after.commit} during the build`);
    }
    current = "packaging";
    rmSync(output, { recursive: true, force: true });
    await steps.package(version, output);
    if (!existsSync(packaged)) {
      throw new Error(`no app at ${packaged}`);
    }
    current = "the launch test on the packaged app";
    await steps.launchTest(join(packaged, "Contents/MacOS", installedApp.name));
    current = "placing";
    checkInstallDir(installDir);
    const placed = placeFirstCopy({ packaged, installDir, checkCopy: steps.checkCopy, say });
    return { exitCode: 0, lastLine: `DM Bench ${version} is in place: ${placed}.` };
  } catch (error) {
    return {
      exitCode: 1,
      lastLine:
        `Not installed: DM Bench ${version} failed at ${current}: ${reasonOf(error)}. ` +
        `${installDir} is as it was.`,
    };
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
};

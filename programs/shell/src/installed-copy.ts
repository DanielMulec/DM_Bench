import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stdout } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

import { forgetApp } from "./replaced-copies.ts";
import { installCopy } from "./installing.ts";
import type { InstallOutcome } from "./installing.ts";
import { processRunsIn } from "./running-copy.ts";

const checkout = join(import.meta.dirname, "../../..");
const minute = 60_000;
const stepLimits = { build: 10 * minute, package: 10 * minute, launchTest: 10 * minute } as const;
const launchTestStepLimitMillis = 60_000;
const afterTermMillis = launchTestStepLimitMillis + 10_000;
const afterKillMillis = 10_000;

const execFileWithin = promisify(execFile);

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const installDirOf = (): string | InstallOutcome => {
  try {
    const { values } = parseArgs({
      options: { "install-dir": { type: "string", default: "/Applications" } },
      strict: true,
    });
    const named = values["install-dir"];
    return named.trim() === ""
      ? { exitCode: 2, lastLine: "Not installed: --install-dir names no folder." }
      : resolve(named);
  } catch (error) {
    return { exitCode: 2, lastLine: `Not installed: ${reasonOf(error)}.` };
  }
};

let stoppedBy: NodeJS.Signals | undefined;
let stopRunning: (() => void) | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stoppedBy ??= signal;
    stopRunning?.();
  });
}
const stopReason = () => (stoppedBy === undefined ? undefined : `stopped by ${stoppedBy}`);

const within = <A>(work: Promise<A>, millis: number) =>
  Promise.race([work, sleep(millis, undefined, { ref: false })]);

const signalGroup = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
};

const runScriptWithinLimit = async (
  script: string,
  args: ReadonlyArray<string>,
  limitMillis: number,
): Promise<void> => {
  const stopped = stopReason();
  if (stopped !== undefined) {
    throw new Error(stopped);
  }
  const child = spawn(process.execPath, [join(checkout, script), ...args], {
    cwd: checkout,
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  const ended = new Promise<{ code: number | null; signal: string | null }>((settle, fail) => {
    child.once("exit", (code, signal) => settle({ code, signal }));
    child.once("error", fail);
  });
  let ending: Promise<void> | undefined;
  const endGroup = () => {
    ending ??= (async () => {
      signalGroup(child, "SIGTERM");
      if ((await within(ended, afterTermMillis)) === undefined) {
        signalGroup(child, "SIGKILL");
        await within(ended, afterKillMillis);
      }
    })();
    return ending;
  };
  stopRunning = () => void endGroup();
  try {
    const end = await within(ended, limitMillis);
    if (end === undefined) {
      await endGroup();
      throw new Error(`${script} ran longer than ${limitMillis / minute} minutes`);
    }
    await ending;
    const stoppedNow = stopReason();
    if (stoppedNow !== undefined) {
      throw new Error(stoppedNow);
    }
    if (end.code !== 0) {
      throw new Error(`${script} ended with ${end.code ?? end.signal}`);
    }
  } finally {
    stopRunning = undefined;
  }
};

const install = async (): Promise<InstallOutcome> => {
  const installDir = installDirOf();
  if (typeof installDir !== "string") {
    return installDir;
  }
  return installCopy({
    checkout,
    installDir,
    scratch: tmpdir(),
    // oxlint-disable-next-line effecttsgo/global-date -- the version stamp names the time of the build
    now: Date.now(),
    stopReason,
    say: (line) => stdout.write(`${line}\n`),
    steps: {
      build: (builtApp) =>
        runScriptWithinLimit(
          "programs/shell/src/build-app.ts",
          ["--output", builtApp],
          stepLimits.build,
        ),
      package: (builtApp, version, output) =>
        runScriptWithinLimit(
          "programs/shell/src/package-app.ts",
          ["--app", builtApp, "--version", version, "--output", output],
          stepLimits.package,
        ),
      launchTest: (executable) =>
        runScriptWithinLimit(
          "scripts/launch-test.ts",
          ["--executable", executable],
          stepLimits.launchTest,
        ),
      checkCopy: async (copy) => {
        await execFileWithin("codesign", ["--verify", "--deep", "--strict", copy], {
          timeout: 2 * minute,
          killSignal: "SIGKILL",
        });
      },
      copyRuns: processRunsIn,
      forget: forgetApp,
    },
  });
};

const { exitCode, lastLine } = await install();
stdout.write(`${lastLine}\n`);
process.exitCode = exitCode;

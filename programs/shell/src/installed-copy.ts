/**
 * Builds the Installed Copy from this checkout and places it: `pnpm installed-copy
 * [--install-dir <folder>]`, into `/Applications` unless another folder is named (#82).
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { stdout } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { installCopy } from "./installing.ts";
import type { InstallOutcome } from "./installing.ts";

const checkout = join(import.meta.dirname, "../../..");
const minute = 60_000;
const stepLimits = { build: 10 * minute, package: 10 * minute, launchTest: 10 * minute } as const;
const afterTermMillis = 30_000;

const finish = ({ exitCode, lastLine }: InstallOutcome): never => {
  stdout.write(`${lastLine}\n`);
  process.exit(exitCode);
};

const readSwitches = () => {
  try {
    return parseArgs({
      options: { "install-dir": { type: "string", default: "/Applications" } },
      strict: true,
    }).values;
  } catch (error) {
    return finish({
      exitCode: 2,
      lastLine: `Not installed: ${error instanceof Error ? error.message : String(error)}.`,
    });
  }
};
const values = readSwitches();

let stoppedBy: NodeJS.Signals | undefined;
let running: ChildProcess | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stoppedBy ??= signal;
    running?.kill("SIGTERM");
  });
}

const within = <A>(work: Promise<A>, millis: number) =>
  Promise.race([work, sleep(millis, undefined, { ref: false })]);

const runScriptWithinLimit = async (
  script: string,
  args: ReadonlyArray<string>,
  limitMillis: number,
): Promise<void> => {
  if (stoppedBy !== undefined) {
    throw new Error(`stopped by ${stoppedBy}`);
  }
  const child = spawn(process.execPath, [join(checkout, script), ...args], {
    cwd: checkout,
    stdio: ["ignore", "inherit", "inherit"],
  });
  running = child;
  const ended = new Promise<{ code: number | null; signal: string | null }>((settle, fail) => {
    child.once("exit", (code, signal) => settle({ code, signal }));
    child.once("error", fail);
  });
  try {
    const end = await within(ended, limitMillis);
    if (end === undefined) {
      child.kill("SIGTERM");
      if ((await within(ended, afterTermMillis)) === undefined) {
        child.kill("SIGKILL");
      }
      throw new Error(`${script} ran longer than ${limitMillis / minute} minutes`);
    }
    if (stoppedBy !== undefined) {
      throw new Error(`stopped by ${stoppedBy}`);
    }
    if (end.code !== 0) {
      throw new Error(`${script} ended with ${end.code ?? end.signal}`);
    }
  } finally {
    running = undefined;
  }
};

finish(
  await installCopy({
    checkout,
    installDir: resolve(values["install-dir"]),
    // oxlint-disable-next-line effecttsgo/global-date -- the version stamp names the time of the build
    now: Date.now(),
    say: (line) => stdout.write(`${line}\n`),
    steps: {
      build: () => runScriptWithinLimit("programs/shell/src/build-app.ts", [], stepLimits.build),
      package: (version, output) =>
        runScriptWithinLimit(
          "programs/shell/src/package-app.ts",
          ["--version", version, "--output", output],
          stepLimits.package,
        ),
      launchTest: (executable) =>
        runScriptWithinLimit(
          "scripts/launch-test.ts",
          ["--executable", executable],
          stepLimits.launchTest,
        ),
      checkCopy: (copy) => {
        execFileSync("codesign", ["--verify", "--deep", "--strict", copy], {
          stdio: "pipe",
          timeout: 2 * minute,
          killSignal: "SIGKILL",
        });
      },
    },
  }),
);

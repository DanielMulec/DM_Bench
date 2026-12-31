import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  globSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { pollMillis, pollUntilFound } from "../launch-test/limits.ts";
import {
  addDescendants,
  identityOf,
  killAndConfirm,
  readProcesses,
  stillRunning,
} from "../launch-test/processes.ts";
import type { SeenProcess } from "../launch-test/processes.ts";
import type { RunFolder, Started } from "./run-folder.ts";

const startLimitMillis = 180_000;
const endLimitMillis = 30_000;
const killLimitMillis = 10_000;

const shellPackage = join(import.meta.dirname, "../../programs/shell");
const hostProgram = "programs/host/src/main.ts";

/** The port in a Data Folder's `debugging-port`, or undefined while it holds none. */
export const portIn = (dataFolder: string): number | undefined => {
  const file = join(dataFolder, "debugging-port");
  const written = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const port = Number(written);
  return /^\d{1,5}$/u.test(written) && port >= 1 && port <= 65_535 ? port : undefined;
};

/** The Shell's process id, as `pnpm dev` prints it. */
export const shellNamedIn = (output: string): number | undefined => {
  const pid = /^DM Bench Development Copy: Shell process (\d+),/mu.exec(output)?.[1];
  return pid === undefined ? undefined : Number(pid);
};

const builtLast = (): string => {
  const [built] = globSync(
    join(shellPackage, "node_modules/.cache/development-copy/*/*.app/Contents/MacOS/*"),
  );
  if (built === undefined) {
    throw new Error("No Development Copy is built yet: start one without a switch first.");
  }
  return built;
};

/**
 * What starts a Development Copy on `dataFolder`: `pnpm dev`'s script, or the copy `built` last where
 * the Shell is given switches, which that script would refuse.
 */
export const startCommand = (
  dataFolder: string,
  switches: ReadonlyArray<string>,
  built: () => string = builtLast,
): readonly [string, ...ReadonlyArray<string>] => {
  if (switches.some((each) => !each.startsWith("--") || each.startsWith("--data-folder"))) {
    throw new Error(
      "Only switches of the Shell may follow the run folder, and no --data-folder: the Data Folder is `data` in the run folder.",
    );
  }
  const onDataFolder = `--data-folder=${dataFolder}`;
  return switches.length === 0
    ? [process.execPath, join(shellPackage, "src/development-copy.ts"), onDataFolder]
    : [built(), shellPackage, onDataFolder, ...switches];
};

const mapOf = (seen: ReadonlyArray<SeenProcess>) =>
  new Map(seen.map((each) => [identityOf(each), each]));

const treeOf = async ({ root }: Started): Promise<Map<string, SeenProcess>> => {
  const rows = await readProcesses();
  const tree = mapOf(stillRunning(rows, mapOf([root])));
  addDescendants(rows, undefined, tree);
  return tree;
};

const leftAfter = async (
  tree: Map<string, SeenProcess>,
  limitMillis: number,
): Promise<ReadonlyArray<SeenProcess>> => {
  const deadline = performance.now() + limitMillis;
  for (;;) {
    const rows = await readProcesses();
    addDescendants(rows, undefined, tree);
    const left = stillRunning(rows, tree);
    if (left.length === 0 || performance.now() >= deadline) {
      return left;
    }
    await sleep(pollMillis);
  }
};

const killAll = async (left: ReadonlyArray<SeenProcess>) => {
  const { errors, running } = await killAndConfirm(
    mapOf(left),
    performance.now() + killLimitMillis,
  );
  if (running.length > 0 || errors.length > 0) {
    throw new Error(
      [...running.map(({ command, pid }) => `still runs: ${pid} ${command}`), ...errors].join("\n"),
    );
  }
};

const lastLinesOf = (log: string): string =>
  readFileSync(log, "utf8").split("\n").slice(-30).join("\n");

/**
 * Starts a Development Copy with its Window hidden and gives what is noted of it once its debugging
 * port is open. It outlives this process; one that does not come up is ended.
 */
export const startCopy = async (
  run: RunFolder,
  switches: ReadonlyArray<string>,
): Promise<{ readonly shell: number; readonly port: number; readonly log: string }> => {
  const before = run.started();
  if (before !== undefined && (await treeOf(before)).size > 0) {
    throw new Error(`This run's Development Copy still runs, below process ${before.root.pid}.`);
  }
  const [program, ...args] = startCommand(run.dataFolder, switches);
  rmSync(join(run.dataFolder, "debugging-port"), { force: true });
  const log = join(run.logs, `start-${readdirSync(run.logs).length + 1}.log`);
  const output = openSync(log, "ax");
  const { ELECTRON_RUN_AS_NODE: _asNode, ...environment } = process.env;
  const child = spawn(program, args, {
    detached: true,
    env: environment,
    stdio: ["ignore", output, output],
  });
  closeSync(output);
  child.on("error", () => undefined);
  child.unref();
  const root = (await readProcesses()).find(({ pid }) => pid === child.pid);
  if (root === undefined) {
    throw new Error(`The Development Copy did not start:\n${lastLinesOf(log)}`);
  }
  const { command, pid, started } = root;
  const noted: Started = { root: { command, pid, started }, log };
  run.noteStarted(noted);
  try {
    const found = await pollUntilFound(
      () => {
        const port = portIn(run.dataFolder);
        const shell =
          switches.length === 0 ? shellNamedIn(readFileSync(log, "utf8")) : noted.root.pid;
        return port === undefined || shell === undefined ? undefined : { port, shell, log };
      },
      startLimitMillis,
      () =>
        child.exitCode === null && child.signalCode === null
          ? undefined
          : `it ended with ${child.exitCode ?? child.signalCode}`,
    );
    run.noteStarted({ ...noted, shell: found.shell });
    return found;
  } catch (error) {
    await killAll(stillRunning(await readProcesses(), await treeOf(noted)));
    throw new Error(
      `The Development Copy did not come up: ${error instanceof Error ? error.message : String(error)}\n${lastLinesOf(log)}`,
      { cause: error },
    );
  }
};

/** What of a Development Copy is told to end: all of it by a quit, or one process by a kill. */
export type Ending = "quit" | "crash the Shell" | "crash the Host";

/** The process an ending signals, out of the copy's processes. */
export const targetOf = (
  ending: Ending,
  { root, shell }: Started,
  tree: ReadonlyArray<SeenProcess>,
): number => {
  if (ending === "quit") {
    return shell ?? root.pid;
  }
  const isTarget =
    ending === "crash the Shell"
      ? ({ pid }: SeenProcess) => pid === shell
      : ({ command }: SeenProcess) => command.includes(hostProgram);
  const target = tree.find(isTarget);
  if (target === undefined) {
    throw new Error(`There is no process to ${ending} among the ${tree.length} that run.`);
  }
  return target.pid;
};

/**
 * Ends the run's Development Copy and gives which of its processes were left half a minute later,
 * each of which was then killed.
 */
export const endCopy = async (
  run: RunFolder,
  ending: Ending,
): Promise<{
  readonly signalled: number;
  readonly processes: number;
  readonly seconds: number;
  readonly left: ReadonlyArray<SeenProcess>;
}> => {
  const noted = run.started();
  const tree = noted === undefined ? new Map<string, SeenProcess>() : await treeOf(noted);
  if (noted === undefined || tree.size === 0) {
    throw new Error("No Development Copy of this run is running.");
  }
  const signalled = targetOf(ending, noted, [...tree.values()]);
  const began = performance.now();
  process.kill(signalled, ending === "quit" ? "SIGTERM" : "SIGKILL");
  const left = await leftAfter(tree, endLimitMillis);
  const seconds = (performance.now() - began) / 1000;
  await killAll(left);
  return { signalled, processes: tree.size, seconds, left };
};

/** What a QA command prints of an ending. */
export const describeEnding = (
  ending: Ending,
  { left, processes, seconds, signalled }: Awaited<ReturnType<typeof endCopy>>,
): string =>
  [
    `To ${ending}, process ${signalled} was signalled; after ${seconds.toFixed(1)} s, ${left.length} of the copy's ${processes} processes were left.`,
    ...left.map(({ command, pid }) => `left, and killed now: ${pid} ${command}`),
    "",
  ].join("\n");

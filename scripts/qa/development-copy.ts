import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  globSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { pollMillis, pollUntilFound, withinLimit } from "../launch-test/limits.ts";
import {
  addDescendants,
  followTree,
  hasEndedAlready,
  identityOf,
  killAndConfirm,
  readProcesses,
  stillRunning,
} from "../launch-test/processes.ts";
import type { SeenProcess } from "../launch-test/processes.ts";
import { holderOf, release, thisMachine, tryToTake } from "../solo/lock.ts";
import type { RunFolder, Started } from "./run-folder.ts";

const startLimitMillis = 180_000;
const endLimitMillis = 30_000;
const killLimitMillis = 10_000;

const shellPackage = join(import.meta.dirname, "../../programs/shell");
const builtCopies = join(shellPackage, "node_modules/.cache/development-copy");
const hostStart = "programs/host/src/main.ts --port ";
const shellSwitches = ["--no-modules"] as const;
type ShellSwitch = (typeof shellSwitches)[number];

const isShellSwitch = (given: string): given is ShellSwitch =>
  shellSwitches.some((each) => each === given);

/** The switches given for the Shell; throws where one of them is not for a QA run to set. */
export const shellSwitchesIn = (given: ReadonlyArray<string>): ReadonlyArray<ShellSwitch> => {
  if (!given.every(isShellSwitch)) {
    throw new Error(
      `Only ${shellSwitches.join(", ")} may follow the run folder: the Data Folder is \`data\` in it, and the Window stays hidden.`,
    );
  }
  return given;
};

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

/** The executable of the copy built last; one still being built is in a folder named so. */
export const builtLastIn = (copies: string): string => {
  const [last] = globSync("*/*.app/Contents/MacOS/*", { cwd: copies })
    .filter((path) => !/^[^/]*\.building-/u.test(path))
    .map((path) => ({ path: join(copies, path), at: statSync(join(copies, path)).mtimeMs }))
    .toSorted((one, other) => other.at - one.at);
  if (last === undefined) {
    throw new Error("No Development Copy is built yet: start one without a switch first.");
  }
  return last.path;
};

/**
 * What starts a Development Copy on `dataFolder`: `pnpm dev`'s script, or the copy `built` last where
 * the Shell is given switches, which that script would refuse.
 */
export const startCommand = (
  dataFolder: string,
  switches: ReadonlyArray<ShellSwitch>,
  built: () => string = () => builtLastIn(builtCopies),
): readonly [string, ...ReadonlyArray<string>] => {
  const onDataFolder = `--data-folder=${dataFolder}`;
  return switches.length === 0
    ? [process.execPath, join(shellPackage, "src/development-copy.ts"), onDataFolder]
    : [built(), shellPackage, onDataFolder, ...switches];
};

const mapOf = (seen: ReadonlyArray<SeenProcess>) =>
  new Map(seen.map((each) => [identityOf(each), each]));

const treeOf = async ({ host, root, shell }: Started): Promise<Map<string, SeenProcess>> => {
  const rows = await readProcesses();
  const tree = mapOf(
    stillRunning(rows, mapOf([root, shell, host].filter((each) => each !== undefined))),
  );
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

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const processOf = ({ command, pid, started }: SeenProcess): SeenProcess => ({
  command,
  pid,
  started,
});

/** The Shell of that id and the Host it started, once both run. */
export const shellAndHostIn = (
  rows: Awaited<ReturnType<typeof readProcesses>>,
  shellPid: number,
): { readonly shell: SeenProcess; readonly host: SeenProcess } | undefined => {
  const running = rows.filter(({ zombie }) => !zombie);
  const shell = running.find(({ pid }) => pid === shellPid);
  const host = running.find(
    ({ command, parent }) => parent === shellPid && command.includes(hostStart),
  );
  return shell === undefined || host === undefined
    ? undefined
    : { shell: processOf(shell), host: processOf(host) };
};

const isUnreaped = ({ exitCode, pid, signalCode }: ChildProcess): boolean =>
  pid !== undefined && exitCode === null && signalCode === null;

const quitThenKillWithGroup = async (child: ChildProcess, seen: Map<string, SeenProcess>) => {
  if (isUnreaped(child)) {
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await withinLimit(ended, killLimitMillis);
  }
  const rows = await readProcesses().catch(() => []);
  addDescendants(rows, isUnreaped(child) ? child.pid : undefined, seen);
  if (child.pid !== undefined && isUnreaped(child)) {
    process.kill(-child.pid, "SIGKILL");
  }
  await killAll([...seen.values()]);
};

interface UpCopy {
  readonly shell: number;
  readonly port: number;
  readonly log: string;
}

const startClaimed = async (
  run: RunFolder,
  [program, ...args]: ReturnType<typeof startCommand>,
  rootIsShell: boolean,
): Promise<UpCopy> => {
  const before = run.started();
  if (before !== undefined && (await treeOf(before)).size > 0) {
    throw new Error(`This run's Development Copy still runs, below process ${before.root.pid}.`);
  }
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
  const { pid: rootPid } = child;
  if (rootPid === undefined) {
    throw new Error(`The Development Copy did not start: ${program}`);
  }
  const followed = followTree(rootPid, () => isUnreaped(child));
  try {
    const root = (await readProcesses()).find(({ pid }) => pid === rootPid);
    if (root === undefined) {
      throw new Error("it was not seen to run");
    }
    const noted: Started = { root: processOf(root), log };
    run.noteStarted(noted);
    const up = await pollUntilFound(
      async () => {
        const port = portIn(run.dataFolder);
        const shellPid = rootIsShell ? rootPid : shellNamedIn(readFileSync(log, "utf8"));
        const both =
          port === undefined || shellPid === undefined
            ? undefined
            : shellAndHostIn(await readProcesses(), shellPid);
        return port === undefined || both === undefined ? undefined : { port, ...both };
      },
      startLimitMillis,
      () => (isUnreaped(child) ? undefined : `it ended with ${child.exitCode ?? child.signalCode}`),
    );
    run.noteStarted({ ...noted, shell: up.shell, host: up.host });
    await followed.stop();
    return { shell: up.shell.pid, port: up.port, log };
  } catch (error) {
    await followed.stop();
    const left = await quitThenKillWithGroup(child, followed.seen).then(
      () => [],
      (error_: unknown) => [reasonOf(error_)],
    );
    throw new Error(
      [`The Development Copy did not come up: ${reasonOf(error)}`, ...left, lastLinesOf(log)].join(
        "\n",
      ),
      { cause: error },
    );
  }
};

/**
 * Starts a Development Copy with its Window hidden and gives what is noted of it once its debugging
 * port is open and its Host runs. It outlives this process; one that does not come up is ended.
 */
export const startCopy = async (
  run: RunFolder,
  switches: ReadonlyArray<ShellSwitch>,
  command = startCommand(run.dataFolder, switches),
): Promise<UpCopy> => {
  if (!tryToTake(run.starting, process.pid, thisMachine)) {
    throw new Error("Another start of this run's Development Copy is under way.");
  }
  try {
    return await startClaimed(run, command, switches.length > 0);
  } finally {
    release(run.starting, process.pid);
  }
};

/** What of a Development Copy is told to end: all of it by a quit, or one process by a kill. */
export type Ending = "quit" | "crash the Shell" | "crash the Host";

/**
 * The process an ending signals, out of those of the copy that run: only one that was noted as the
 * copy came up. A quit may find none, where only others of the copy were left.
 */
export const targetOf = (
  ending: Ending,
  { host, root, shell }: Started,
  tree: ReadonlyArray<SeenProcess>,
): SeenProcess | undefined => {
  const wanted = { quit: [shell, root], "crash the Shell": [shell], "crash the Host": [host] };
  const target = wanted[ending]
    .filter((each) => each !== undefined)
    .find((each) => tree.some((running) => identityOf(running) === identityOf(each)));
  if (target === undefined && ending !== "quit") {
    throw new Error(`There is no process to ${ending} among the ${tree.length} that run.`);
  }
  return target;
};

const signalIfRunning = async (target: SeenProcess, signal: NodeJS.Signals): Promise<boolean> => {
  if (stillRunning(await readProcesses(), mapOf([target])).length === 0) {
    return false;
  }
  try {
    return process.kill(target.pid, signal);
  } catch (error) {
    if (hasEndedAlready(error)) {
      return false;
    }
    throw error;
  }
};

/**
 * Ends the run's Development Copy and gives which of its processes were left at the limit, half a
 * minute later, each of which was then killed.
 */
export const endCopy = async (
  run: RunFolder,
  ending: Ending,
  limitMillis = endLimitMillis,
): Promise<{
  readonly signalled: number | undefined;
  readonly processes: number;
  readonly seconds: number;
  readonly left: ReadonlyArray<SeenProcess>;
}> => {
  const noted = run.started();
  const tree = noted === undefined ? new Map<string, SeenProcess>() : await treeOf(noted);
  if (noted === undefined || tree.size === 0) {
    throw new Error(
      holderOf(run.starting) === undefined
        ? "No Development Copy of this run is running."
        : "This run's Development Copy is only just being started: try again.",
    );
  }
  const target = targetOf(ending, noted, [...tree.values()]);
  const began = performance.now();
  const wasSignalled =
    target !== undefined &&
    (await signalIfRunning(target, ending === "quit" ? "SIGTERM" : "SIGKILL"));
  if (!wasSignalled && ending !== "quit") {
    throw new Error(`The process to ${ending} ended by itself.`);
  }
  const left = await leftAfter(tree, limitMillis);
  const seconds = (performance.now() - began) / 1000;
  await killAll(left);
  return {
    signalled: wasSignalled ? target.pid : undefined,
    processes: tree.size,
    seconds,
    left,
  };
};

/** What a QA command prints of an ending. */
export const describeEnding = (
  ending: Ending,
  { left, processes, seconds, signalled }: Awaited<ReturnType<typeof endCopy>>,
): string =>
  [
    `To ${ending}, ${signalled === undefined ? "nothing was signalled, as the Shell had ended" : `process ${signalled} was signalled`}; after ${seconds.toFixed(1)} s, ${left.length} of the copy's ${processes} processes were left.`,
    ...left.map(({ command, pid }) => `left, and killed now: ${pid} ${command}`),
    "",
  ].join("\n");

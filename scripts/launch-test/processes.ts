import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

/** A process as `ps` listed it; its id and start time tell it from a later process of that id. */
export interface SeenProcess {
  readonly pid: number;
  readonly started: string;
  readonly command: string;
}

interface ProcessRow extends SeenProcess {
  readonly parent: number;
  readonly zombie: boolean;
}

const run = promisify(execFile);
const psLimitMillis = 5000;
const pollMillis = 100;

const rowPattern =
  /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s(.*))?$/u;

/** The key of a process in a map of seen ones. */
export const identityOf = ({ pid, started }: SeenProcess): string => `${pid} ${started}`;

const rowOf = (line: string): ProcessRow => {
  const [, pid, parent, state, started, command] = rowPattern.exec(line) ?? [];
  if (pid === undefined || parent === undefined || state === undefined || started === undefined) {
    throw new Error(`ps printed a line that is no process: ${line}`);
  }
  return {
    pid: Number(pid),
    parent: Number(parent),
    zombie: state.startsWith("Z"),
    started: started.replaceAll(/\s+/gu, " "),
    command: command ?? "",
  };
};

/** Every process of the machine now. Fails when `ps` fails, takes too long or prints a line it cannot read. */
export const readProcesses = async (): Promise<ReadonlyArray<ProcessRow>> => {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,stat=,lstart=,command="], {
    env: { ...process.env, LC_ALL: "C" },
    timeout: psLimitMillis,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
  const rows = stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(rowOf);
  if (!rows.some(({ pid }) => pid === process.pid)) {
    throw new Error("ps did not list the launch test's own process");
  }
  return rows;
};

/**
 * Adds to `seen` the root and every process below it or below a process seen before. A process
 * whose parent ended gets another parent:
 * https://pubs.opengroup.org/onlinepubs/9799919799/functions/_exit.html
 */
export const addDescendants = (
  rows: ReadonlyArray<ProcessRow>,
  root: number,
  seen: Map<string, SeenProcess>,
): void => {
  const rootRow = rows.find(({ pid }) => pid === root);
  if (rootRow !== undefined && ![...seen.values()].some(({ pid }) => pid === root)) {
    seen.set(identityOf(rootRow), rootRow);
  }
  const below = new Set(rows.flatMap((row) => (seen.has(identityOf(row)) ? [row.pid] : [])));
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (below.has(row.parent) && !below.has(row.pid)) {
        below.add(row.pid);
        seen.set(identityOf(row), { pid: row.pid, started: row.started, command: row.command });
        grew = true;
      }
    }
  }
};

/** The processes of `seen` that still run, a zombie left out. */
export const stillRunning = (
  rows: ReadonlyArray<ProcessRow>,
  seen: ReadonlyMap<string, SeenProcess>,
): ReadonlyArray<SeenProcess> => rows.filter((row) => !row.zombie && seen.has(identityOf(row)));

const hasEndedAlready = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

/**
 * Kills each of `left` that still runs as the process that was seen, and waits up to
 * `limitMillis` for them to end; the ones that still run then.
 */
export const killAndConfirm = async (
  left: ReadonlyArray<SeenProcess>,
  limitMillis: number,
): Promise<ReadonlyArray<SeenProcess>> => {
  const targets = new Map(left.map((one) => [identityOf(one), one]));
  for (const { pid } of stillRunning(await readProcesses(), targets)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (!hasEndedAlready(error)) {
        throw error;
      }
    }
  }
  const deadline = performance.now() + limitMillis;
  let running = stillRunning(await readProcesses(), targets);
  while (running.length > 0 && performance.now() < deadline) {
    await sleep(pollMillis);
    running = stillRunning(await readProcesses(), targets);
  }
  return running;
};

/** Follows the processes below `root` from now on, until `stop`; a failed reading is kept. */
export const followTree = (root: number) => {
  const seen = new Map<string, SeenProcess>();
  let failure: string | undefined;
  let following = true;
  const reading = (async () => {
    while (following) {
      try {
        addDescendants(await readProcesses(), root, seen);
      } catch (error) {
        failure ??= error instanceof Error ? error.message : String(error);
      }
      await sleep(pollMillis);
    }
  })();
  return {
    seen,
    failure: () => failure,
    stop: async () => {
      following = false;
      await reading;
    },
  };
};

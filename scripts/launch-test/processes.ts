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

export const identityOf = ({ pid, started }: SeenProcess): string => `${pid} ${started}`;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
    command: (command ?? "").trim(),
  };
};

/**
 * Every process of the machine now, read within `limitMillis`. Fails when `ps` fails, takes
 * longer or prints a line it cannot read.
 */
export const readProcesses = async (
  limitMillis = psLimitMillis,
): Promise<ReadonlyArray<ProcessRow>> => {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,stat=,lstart=,command="], {
    env: { ...process.env, LC_ALL: "C" },
    timeout: Math.ceil(Math.max(1, Math.min(limitMillis, psLimitMillis))),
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
 * Adds to `seen` the root, when named, and every process below it or below a process seen
 * before. A process whose parent ended gets another parent:
 * https://pubs.opengroup.org/onlinepubs/9799919799/functions/_exit.html
 */
export const addDescendants = (
  rows: ReadonlyArray<ProcessRow>,
  root: number | undefined,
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

/** Whether a signal failed because its process had ended. */
export const hasEndedAlready = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

const killEach = (targets: ReadonlyArray<SeenProcess>): ReadonlyArray<string> =>
  targets.flatMap(({ pid }) => {
    try {
      process.kill(pid, "SIGKILL");
      return [];
    } catch (error) {
      return hasEndedAlready(error) ? [] : [`killing ${pid}: ${reasonOf(error)}`];
    }
  });

/** What was still running at the deadline, and each reading or killing that failed. */
export interface Unconfirmed {
  readonly running: ReadonlyArray<SeenProcess>;
  readonly errors: ReadonlyArray<string>;
}

/**
 * Until `deadline` (of `performance.now()`): kills each of `targets` that still runs as the
 * process that was seen, and reads again until none runs. A failed reading is tried again.
 */
export const killAndConfirm = async (
  targets: ReadonlyMap<string, SeenProcess>,
  deadline: number,
): Promise<Unconfirmed> => {
  const errors = new Set<string>();
  let running: ReadonlyArray<SeenProcess> = [...targets.values()];
  let killed = false;
  while (running.length > 0 && performance.now() < deadline) {
    try {
      running = stillRunning(await readProcesses(deadline - performance.now()), targets);
    } catch (error) {
      errors.add(`reading the processes: ${reasonOf(error)}`);
      await sleep(pollMillis);
      continue;
    }
    if (!killed) {
      killed = true;
      for (const error of killEach(running)) {
        errors.add(error);
      }
    } else if (running.length > 0) {
      await sleep(pollMillis);
    }
  }
  return { running, errors: [...errors] };
};

/**
 * Follows the processes below `root` from now on, until `stop`. The root counts only from a
 * reading begun while `rootUnreaped` holds, so that its id is not yet free for another process.
 */
export const followTree = (root: number, rootUnreaped: () => boolean) => {
  const seen = new Map<string, SeenProcess>();
  let failure: string | undefined;
  let following = true;
  const reading = (async () => {
    while (following) {
      const rootStill = rootUnreaped();
      try {
        addDescendants(await readProcesses(), rootStill ? root : undefined, seen);
      } catch (error) {
        failure ??= reasonOf(error);
      }
      await sleep(pollMillis);
    }
  })();
  return {
    seen,
    rootSeen: () => [...seen.values()].some(({ pid }) => pid === root),
    failure: () => failure,
    stop: async () => {
      following = false;
      await reading;
    },
  };
};

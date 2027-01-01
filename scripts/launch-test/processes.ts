import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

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

// A process whose parent ended gets another parent:
// https://pubs.opengroup.org/onlinepubs/9799919799/functions/_exit.html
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

export const stillRunning = (
  rows: ReadonlyArray<ProcessRow>,
  seen: ReadonlyMap<string, SeenProcess>,
): ReadonlyArray<SeenProcess> => rows.filter((row) => !row.zombie && seen.has(identityOf(row)));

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

export interface Unconfirmed {
  readonly running: ReadonlyArray<SeenProcess>;
  readonly errors: ReadonlyArray<string>;
}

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

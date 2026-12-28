import { execFileSync } from "node:child_process";

export interface SeenProcess {
  readonly pid: number;
  readonly command: string;
}

const processLine = /^\s*(\d+)\s+(\d+)\s(.*)$/u;

const processTable = (): ReadonlyArray<SeenProcess & { readonly parent: number }> =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const [, pid, parent, command] = processLine.exec(line) ?? [];
      return pid === undefined || parent === undefined || command === undefined
        ? []
        : [{ pid: Number(pid), parent: Number(parent), command }];
    });

/**
 * Adds to `seen` every process that runs below `root` now. A process whose parent ended is
 * handed to another parent, so the tree is read while the root still runs.
 */
export const addDescendants = (root: number, seen: Map<number, SeenProcess>): void => {
  const table = processTable();
  const below = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { command, parent, pid } of table) {
      if (below.has(parent) && !below.has(pid)) {
        below.add(pid);
        seen.set(pid, { pid, command });
        grew = true;
      }
    }
  }
};

/** The processes of `seen` that still run: the same id with the same command line. */
export const stillRunning = (seen: ReadonlyMap<number, SeenProcess>): ReadonlyArray<SeenProcess> =>
  processTable().filter(({ command, pid }) => seen.get(pid)?.command === command);

const hasEndedAlready = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

/** Kills each of `left` by its id, also when one ended meanwhile. */
export const kill = (left: ReadonlyArray<SeenProcess>): void => {
  for (const { pid } of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (!hasEndedAlready(error)) {
        throw error;
      }
    }
  }
};

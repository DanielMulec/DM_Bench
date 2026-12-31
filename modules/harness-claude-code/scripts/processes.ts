import { Clock, Console, Duration, Effect } from "effect";
import { execFileSync } from "node:child_process";

interface ProcessRow {
  readonly pid: string;
  readonly ppid: string;
  readonly command: string;
}

const processes = (): ReadonlyArray<ProcessRow> =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 10_000 })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match?.[1] === undefined || match[2] === undefined
        ? []
        : [{ pid: match[1], ppid: match[2], command: match[3] ?? "" }];
    });

const withDescendants = (rows: ReadonlyArray<ProcessRow>, roots: ReadonlySet<string>) => {
  const below = new Set(roots);
  let grown = true;
  while (grown) {
    grown = false;
    for (const row of rows) {
      if (!below.has(row.pid) && below.has(row.ppid)) {
        below.add(row.pid);
        grown = true;
      }
    }
  }
  return rows.filter((row) => below.has(row.pid));
};

const described = (row: ProcessRow) => `${row.pid} ${row.command}`;

const runsClaudeCodeItself = (command: string): boolean => /(^|\/)claude(\s|$)/u.test(command);

/** The `claude` processes that descend from this process, with every process they started. */
export const claudeProcesses = (): ReadonlyArray<string> => {
  const rows = processes();
  const ours = withDescendants(rows, new Set([String(process.pid)]));
  const claude = ours.filter((row) => runsClaudeCodeItself(row.command));
  return withDescendants(rows, new Set(claude.map((row) => row.pid))).map(described);
};

/** The processes that descend from the one with that id, as `claudeProcesses` describes them. */
export const processesBelow = (pid: number): ReadonlyArray<string> => {
  const root = String(pid);
  return withDescendants(processes(), new Set([root]))
    .filter((row) => row.pid !== root)
    .map(described);
};

/** Whether a process, as `claudeProcesses` describes it, is Claude Code itself. */
export const isClaudeCodeItself = (entry: string): boolean =>
  runsClaudeCodeItself(entry.replace(/^\d+ /u, ""));

/** The id of a process as `claudeProcesses` describes it, when it is a positive integer. */
export const pidOf = (entry: string): number | undefined => {
  const pid = Number(/^\d+/u.exec(entry)?.[0] ?? Number.NaN);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

// A Turn's query starts Claude Code with `--permission-mode=`; DM Bench's title call starts it
// with none (#93, `src/title-call.ts`).
const startedForATurn = (entry: string): boolean =>
  isClaudeCodeItself(entry) && entry.includes(" --permission-mode=");

/** The Claude Code processes running now that a Turn's query started. */
export const turnProcesses = (): ReadonlyArray<string> => claudeProcesses().filter(startedForATurn);

const turnIdsOf = (entries: ReadonlyArray<string>) =>
  entries.filter(startedForATurn).flatMap((entry) => pidOf(entry) ?? []);

/**
 * The ids of the Turn processes seen after a first Turn, and of those among the processes seen
 * while a second Turn's answer streamed.
 */
export const turnProcessIds = (
  afterTheFirst: ReadonlyArray<string>,
  duringTheSecond: ReadonlyArray<string>,
) => ({ first: turnIdsOf(afterTheFirst), second: turnIdsOf(duringTheSecond) });

/** Of the processes given as `claudeProcesses` described them, those that still run. */
export const stillRunning = (seen: ReadonlyArray<string>): ReadonlyArray<string> => {
  const now = new Set(processes().map(described));
  return seen.filter((entry) => now.has(entry));
};

const processesEndWithin = Duration.seconds(15);

/** How often `awaitGone` looks whether the processes are gone. */
export const goneLookedForEvery = Duration.millis(200);

/** Waits until none of the processes is left, or the time is up; those still left. */
export const awaitGone = Effect.fnUntraced(function* (
  seen: ReadonlyArray<string>,
  within: Duration.Duration = processesEndWithin,
) {
  const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
  while (stillRunning(seen).length > 0 && (yield* Clock.currentTimeMillis) < until) {
    yield* Effect.sleep(goneLookedForEvery);
  }
  return stillRunning(seen);
});

const killIfThere = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
  }
};

/**
 * Waits as `awaitGone` does, then kills those of the processes still left, each by the id it was seen
 * with and only while that id is still the process seen; those that had to be killed.
 */
export const endThoseLeft = Effect.fnUntraced(function* (
  seen: ReadonlyArray<string>,
  within: Duration.Duration = processesEndWithin,
) {
  const left = yield* awaitGone(seen, within);
  for (const entry of stillRunning(left)) {
    const pid = pidOf(entry);
    if (pid !== undefined) {
      yield* Console.log(`Outlived what started it, and is killed: ${entry}`);
      killIfThere(pid);
    }
  }
  for (const entry of yield* awaitGone(left)) {
    yield* Console.log(`Could not be killed: ${entry}`);
  }
  return left;
});

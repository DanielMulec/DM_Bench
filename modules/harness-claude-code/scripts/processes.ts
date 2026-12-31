import { Clock, Console, Duration, Effect } from "effect";
import { execFileSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";

/**
 * A process as `ps` listed it. Its id and start time tell it from a later process of that id, also
 * once it runs another command; the command only tells a reader what it was.
 */
export interface ProcessIdentity {
  readonly pid: number;
  readonly startedAt: string;
  readonly command: string;
}

interface ProcessRow extends ProcessIdentity {
  readonly ppid: number;
}

const rowPattern =
  /^\s*([1-9]\d*)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/u;

const rowsOf = (line: string): ReadonlyArray<ProcessRow> => {
  const [, pid, ppid, state, startedAt, command = ""] = rowPattern.exec(line) ?? [];
  if (pid === undefined || ppid === undefined || state === undefined || startedAt === undefined) {
    throw new Error(`ps printed a line that is no process: ${line}`);
  }
  const hasEnded = state.startsWith("Z");
  return hasEnded
    ? []
    : [
        {
          pid: Number(pid),
          ppid: Number(ppid),
          startedAt: startedAt.replaceAll(/\s+/gu, " "),
          command: command.trim(),
        },
      ];
};

const processes = (): ReadonlyArray<ProcessRow> =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,stat=,lstart=,command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
  })
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap(rowsOf);

const keyOf = ({ pid, startedAt }: ProcessIdentity): string => `${pid} ${startedAt}`;

export const isSameProcess = (one: ProcessIdentity, other: ProcessIdentity): boolean =>
  keyOf(one) === keyOf(other);

/** Each process once, as it was seen first. */
export const eachOnce = (seen: ReadonlyArray<ProcessIdentity>): ReadonlyArray<ProcessIdentity> =>
  seen.filter((each, at) => seen.findIndex((other) => isSameProcess(other, each)) === at);

/** The process as a report names it. */
export const described = ({ command, pid }: ProcessIdentity): string => `${pid} ${command}`;

const withDescendants = (rows: ReadonlyArray<ProcessRow>, roots: ReadonlySet<number>) => {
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

const identityOf = ({ command, pid, startedAt }: ProcessRow): ProcessIdentity => ({
  pid,
  startedAt,
  command,
});

/** Whether the process is Claude Code itself. */
export const isClaudeCodeItself = ({ command }: ProcessIdentity): boolean =>
  /(^|\/)claude(\s|$)/u.test(command);

/** The `claude` processes that descend from this process, with every process they started. */
export const claudeProcesses = (): ReadonlyArray<ProcessIdentity> => {
  const rows = processes();
  const ours = withDescendants(rows, new Set([process.pid]));
  const claude = ours.filter(isClaudeCodeItself);
  return withDescendants(rows, new Set(claude.map((row) => row.pid))).map(identityOf);
};

const processesBelow = (root: number): ReadonlyArray<ProcessIdentity> =>
  withDescendants(processes(), new Set([root]))
    .filter((row) => row.pid !== root)
    .map(identityOf);

// A Turn's query starts Claude Code with `--permission-mode=`; DM Bench's title call starts it
// with none (#93, `src/title-call.ts`).
const startedForATurn = (seen: ProcessIdentity): boolean =>
  isClaudeCodeItself(seen) && seen.command.includes(" --permission-mode=");

/** The Claude Code processes running now that a Turn's query started. */
export const turnProcesses = (): ReadonlyArray<ProcessIdentity> =>
  claudeProcesses().filter(startedForATurn);

const turnIdsOf = (seen: ReadonlyArray<ProcessIdentity>) =>
  seen.flatMap((each) => (startedForATurn(each) ? [each.pid] : []));

/**
 * The ids of the Turn processes seen after a first Turn, and of those among the processes seen
 * while a second Turn's answer streamed.
 */
export const turnProcessIds = (
  afterTheFirst: ReadonlyArray<ProcessIdentity>,
  duringTheSecond: ReadonlyArray<ProcessIdentity>,
) => ({ first: turnIdsOf(afterTheFirst), second: turnIdsOf(duringTheSecond) });

/** Of the processes, those that still run, whatever command they run now. */
export const stillRunning = (
  seen: ReadonlyArray<ProcessIdentity>,
): ReadonlyArray<ProcessIdentity> => {
  const now = new Set(processes().map(keyOf));
  return seen.filter((each) => now.has(keyOf(each)));
};

const processesEndWithin = Duration.seconds(15);

/** How often `awaitGone` looks whether the processes are gone. */
export const goneLookedForEvery = Duration.millis(200);

/** Waits until none of the processes is left, or the time is up; those still left. */
export const awaitGone = Effect.fnUntraced(function* (
  seen: ReadonlyArray<ProcessIdentity>,
  within: Duration.Duration = processesEndWithin,
) {
  const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
  while (stillRunning(seen).length > 0 && (yield* Clock.currentTimeMillis) < until) {
    yield* Effect.sleep(goneLookedForEvery);
  }
  return stillRunning(seen);
});

const killIfStillThere = (seen: ProcessIdentity): boolean => {
  if (stillRunning([seen]).length === 0) {
    return false;
  }
  try {
    process.kill(seen.pid, "SIGKILL");
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
    return false;
  }
};

/**
 * Waits as `awaitGone` does, then kills those of the processes still left, each looked for once more
 * right before; all that were left, also one that ended by itself before it could be killed.
 */
export const endThoseLeft = Effect.fnUntraced(function* (
  seen: ReadonlyArray<ProcessIdentity>,
  within: Duration.Duration = processesEndWithin,
) {
  const left = yield* awaitGone(seen, within);
  for (const each of left) {
    const killed = yield* Effect.sync(() => killIfStillThere(each));
    yield* Console.log(
      `Outlived what started it, and ${killed ? "was killed" : "was gone before it could be"}: ${described(each)}`,
    );
  }
  for (const each of yield* awaitGone(left)) {
    yield* Console.log(`Could not be killed: ${described(each)}`);
  }
  return left;
});

/**
 * What a child process starts, gathered by each `look`, which gives those below it now: a process
 * whose parent ended is below it no more. A look at a child that ended finds none, as its id may be
 * another's. `endThoseLeft` is for all that any look saw.
 */
export const startedBy = (child: Pick<ChildProcess, "exitCode" | "pid" | "signalCode">) => {
  let seen: ReadonlyArray<ProcessIdentity> = [];
  return {
    look: (): ReadonlyArray<ProcessIdentity> => {
      const runs = child.exitCode === null && child.signalCode === null;
      const below = runs && child.pid !== undefined ? processesBelow(child.pid) : [];
      seen = eachOnce([...seen, ...below]);
      return below;
    },
    endThoseLeft: (within?: Duration.Duration) => Effect.suspend(() => endThoseLeft(seen, within)),
  };
};

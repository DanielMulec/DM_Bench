import { Clock, Console, Duration, Effect, Exit, Schema } from "effect";
import { execFileSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export interface ProcessIdentity {
  readonly pid: number;
  readonly startedAt: string;
  readonly command: string;
}

export const PrintedProcessId = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
);

const ProcessRow = Schema.Struct({
  pid: PrintedProcessId,
  ppid: Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  startedAt: Schema.NonEmptyString,
  command: Schema.String,
});

type ProcessRow = typeof ProcessRow.Type;

const decodeRow = Schema.decodeUnknownSync(ProcessRow);

const rowPattern =
  /^\s*([1-9]\d*)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/u;

const rowsOf = (line: string): ReadonlyArray<ProcessRow> => {
  const [, pid, ppid, state, startedAt, command = ""] = rowPattern.exec(line) ?? [];
  if (state === undefined || startedAt === undefined) {
    throw new Error(`ps printed a line that is no process: ${line}`);
  }
  const hasEnded = state.startsWith("Z");
  return hasEnded
    ? []
    : [
        decodeRow({
          pid,
          ppid,
          startedAt: startedAt.replaceAll(/\s+/gu, " "),
          command: command.trim(),
        }),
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

export const isSameProcess = (
  one: ProcessIdentity | undefined,
  other: ProcessIdentity | undefined,
): boolean => one !== undefined && other !== undefined && keyOf(one) === keyOf(other);

export const eachOnce = (seen: ReadonlyArray<ProcessIdentity>): ReadonlyArray<ProcessIdentity> =>
  seen.filter((each, at) => seen.findIndex((other) => isSameProcess(other, each)) === at);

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

export const isClaudeCodeItself = ({ command }: ProcessIdentity): boolean =>
  /(^|\/)claude(\s|$)/u.test(command);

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

export const turnProcessesAmong = (
  seen: ReadonlyArray<ProcessIdentity>,
): ReadonlyArray<ProcessIdentity> => seen.filter(startedForATurn);

export const turnProcesses = (): ReadonlyArray<ProcessIdentity> =>
  turnProcessesAmong(claudeProcesses());

export const stillRunning = (
  seen: ReadonlyArray<ProcessIdentity>,
): ReadonlyArray<ProcessIdentity> => {
  const now = new Set(processes().map(keyOf));
  return seen.filter((each) => now.has(keyOf(each)));
};

const processesEndWithin = Duration.seconds(15);

export const goneLookedForEvery = Duration.millis(200);

export const awaitGone = Effect.fnUntraced(function* (
  seen: ReadonlyArray<ProcessIdentity>,
  within: Duration.Duration = processesEndWithin,
) {
  const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
  let left = stillRunning(seen);
  while (left.length > 0 && (yield* Clock.currentTimeMillis) < until) {
    yield* Effect.sleep(goneLookedForEvery);
    left = stillRunning(seen);
  }
  return left;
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

const endOne = (each: ProcessIdentity) =>
  Effect.sync(() => killIfStillThere(each)).pipe(
    Effect.tap((killed) =>
      Console.log(
        `Outlived what started it, and ${killed ? "was killed" : "was gone before it could be"}: ${described(each)}`,
      ),
    ),
    Effect.catchDefect((defect) =>
      Effect.as(
        Console.log(
          `Outlived what started it, and could not be verified and killed: ${described(each)}: ${String(defect)}`,
        ),
        false,
      ),
    ),
  );

export const endThoseLeft = Effect.fnUntraced(function* (
  seen: ReadonlyArray<ProcessIdentity>,
  within: Duration.Duration = processesEndWithin,
) {
  const left = yield* awaitGone(seen, within).pipe(
    Effect.catchDefect((defect) =>
      Effect.as(
        Console.log(`Could not look which processes are left of ${seen.length}: ${String(defect)}`),
        seen,
      ),
    ),
  );
  const killed: Array<ProcessIdentity> = [];
  for (const each of left) {
    if (yield* endOne(each)) {
      killed.push(each);
    }
  }
  yield* awaitGone(killed).pipe(
    Effect.flatMap(
      Effect.forEach((each) => Console.log(`Could not be killed: ${described(each)}`)),
    ),
    Effect.catchDefect((defect) =>
      Console.log(`Could not look whether the killed processes are gone: ${String(defect)}`),
    ),
  );
  return left;
});

export const trackDescendants = (child: Pick<ChildProcess, "exitCode" | "pid" | "signalCode">) => {
  let captured: ReadonlyArray<ProcessIdentity> = [];
  let outlived: ReadonlyArray<ProcessIdentity> = [];
  const capture = (): ReadonlyArray<ProcessIdentity> => {
    const idIsItsOwn = child.exitCode === null && child.signalCode === null;
    const below = idIsItsOwn && child.pid !== undefined ? processesBelow(child.pid) : [];
    captured = eachOnce([...captured, ...below]);
    return below;
  };
  const endAfter = Effect.fnUntraced(function* (
    childEnds: Effect.Effect<void>,
    within?: Duration.Duration,
  ) {
    const lastCapture = yield* Effect.exit(Effect.sync(capture));
    const ended = yield* Effect.exit(childEnds);
    outlived = yield* endThoseLeft(captured, within);
    yield* Exit.asVoidAll([ended, lastCapture]);
  });
  return { capture, endAfter, outlived: () => outlived };
};

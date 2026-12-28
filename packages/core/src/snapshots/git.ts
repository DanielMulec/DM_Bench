import { Data, Duration, Effect, Option } from "effect";
import { spawn } from "node:child_process";

/** `git` did not run, ended in failure, or printed what DM Bench cannot read. */
export class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly args: ReadonlyArray<string>;
  /** Whether no `git` was found on the search path. */
  readonly missing: boolean;
  /** The exit code, or null when `git` did not run, was ended by a signal or by its limit. */
  readonly code: number | null;
  readonly stderr: string;
}> {}

/** That `git` ran and printed what DM Bench cannot read. */
export const unreadable = (args: ReadonlyArray<string>, printed: string) =>
  new GitFailed({ args, missing: false, code: 0, stderr: `Unreadable output: ${printed}` });

/**
 * The records of what `git` printed, each ended by `end`, as a run with `-z` ends each with NUL;
 * an output that does not end with `end` is refused whole.
 */
export const recordsOf = (
  args: ReadonlyArray<string>,
  printed: string,
  end: "\0" | "\n",
): Effect.Effect<ReadonlyArray<string>, GitFailed> => {
  if (printed === "") {
    return Effect.succeed([]);
  }
  return printed.endsWith(end)
    ? Effect.succeed(printed.slice(0, -1).split(end))
    : Effect.fail(unreadable(args, printed));
};

// Every setting here keeps a capture from writing anything of the repository's but objects and
// DM Bench's own ref: no hook runs (`update-ref` runs `reference-transaction`,
// https://git-scm.com/docs/githooks#_reference_transaction), no reflog is written, no split
// index or file system monitor writes beside the index, no commit is signed, and no automatic
// cleanup starts.
const settings = [
  "core.hooksPath=/dev/null",
  "core.quotepath=false",
  "core.logAllRefUpdates=false",
  "core.splitIndex=false",
  "core.fsmonitor=false",
  "commit.gpgSign=false",
  "gc.auto=0",
  "maintenance.auto=false",
].flatMap((setting) => ["-c", setting]);

const benchIdentity = { name: "DM Bench", email: "dm-bench@localhost" };

// Git takes these from the environment ahead of the folder it runs in
// (https://git-scm.com/docs/git#_environment_variables); a Host started inside a hook of
// another repository would otherwise capture that one.
const namesARepositoryOfTheCallers = (name: string) => name.startsWith("GIT_");

// Git reads settings from `GIT_CONFIG_COUNT` and the numbered `GIT_CONFIG_KEY_<n>` and
// `GIT_CONFIG_VALUE_<n>`, a key whole without splitting it at `=` as `-c` does
// (https://git-scm.com/docs/git-config#Documentation/git-config.txt-GITCONFIGCOUNT).
const settingsInEnvironment = (
  config: ReadonlyArray<readonly [string, string]>,
): Record<string, string> =>
  Object.fromEntries<string>([
    ["GIT_CONFIG_COUNT", String(config.length)],
    ...config.flatMap(([key, value], at): ReadonlyArray<readonly [string, string]> => [
      [`GIT_CONFIG_KEY_${at}`, key],
      [`GIT_CONFIG_VALUE_${at}`, value],
    ]),
  ]);

const environment = (run: GitRun) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !namesARepositoryOfTheCallers(name) && name !== "LC_ALL",
    ),
  ),
  LC_ALL: "C",
  GIT_AUTHOR_NAME: benchIdentity.name,
  GIT_AUTHOR_EMAIL: benchIdentity.email,
  GIT_COMMITTER_NAME: benchIdentity.name,
  GIT_COMMITTER_EMAIL: benchIdentity.email,
  GIT_TERMINAL_PROMPT: "0",
  ...(run.index === undefined ? null : { GIT_INDEX_FILE: run.index }),
  ...(run.config === undefined ? null : settingsInEnvironment(run.config)),
});

const outputLimit = 64 * 1024 * 1024;
const errorOutputKept = 64 * 1024;
const runsAtMost = "1 minute";
const endsAtMostAfterItsKill = Duration.seconds(5);

/** What one `git` run is handed beside its arguments. */
export interface GitRun {
  /** The index file it uses in place of the repository's own. */
  readonly index?: string;
  /** What it reads on its standard input. */
  readonly input?: string;
  /** Settings for this run alone, each a key and its value, beside the ones every run has. */
  readonly config?: ReadonlyArray<readonly [string, string]>;
}

/** What a run printed, and whether that is all of it or it was ended once it printed enough. */
export interface Printed {
  readonly out: Buffer;
  readonly whole: boolean;
}

const runGit = (
  folder: string,
  args: ReadonlyArray<string>,
  run: GitRun,
  enough: number,
): Effect.Effect<Printed, GitFailed> =>
  Effect.callback<Printed, GitFailed>((resume) => {
    const child = spawn("git", ["-C", folder, ...settings, ...args], {
      env: environment(run),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Array<Buffer> = [];
    const err: Array<Buffer> = [];
    let errPrinted = 0;
    let printed = 0;
    let ended = false;
    let printedEnough = false;
    const endAll = () => {
      if (!ended && child.pid !== undefined) {
        ended = true;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    // A process ended by a signal emits `exit` also while a process it started holds its
    // output open, and `close` only once that output closed
    // (https://nodejs.org/api/child_process.html#event-exit).
    const exited = new Promise<void>((settled) => {
      child.once("exit", () => settled());
      child.once("close", () => settled());
      child.once("error", () => settled());
    });
    child.stdout.on("data", (chunk: Buffer) => {
      printed += chunk.length;
      out.push(chunk);
      if (printed >= enough && !ended) {
        printedEnough = true;
        endAll();
      } else if (printed > outputLimit) {
        endAll();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errPrinted < errorOutputKept) {
        err.push(chunk.subarray(0, errorOutputKept - errPrinted));
        errPrinted += chunk.length;
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(run.input ?? "");
    let answered = false;
    const answer = (effect: Effect.Effect<Printed, GitFailed>) => {
      if (!answered) {
        answered = true;
        resume(effect);
      }
    };
    const failed = (missing: boolean, code: number | null) =>
      Effect.fail(
        new GitFailed({ args, missing, code, stderr: Buffer.concat(err).toString("utf8").trim() }),
      );
    child.once("error", (error: NodeJS.ErrnoException) => {
      answer(failed(error.code === "ENOENT", null));
    });
    const answerAtItsEnd = (code: number | null) => {
      if (printedEnough) {
        answer(Effect.succeed({ out: Buffer.concat(out).subarray(0, enough), whole: false }));
        return;
      }
      answer(
        code === 0 && !ended
          ? Effect.succeed({ out: Buffer.concat(out), whole: true })
          : failed(false, ended ? null : code),
      );
    };
    child.once("close", answerAtItsEnd);
    child.once("exit", (code) => {
      if (ended) {
        child.stdout.destroy();
        child.stderr.destroy();
        answerAtItsEnd(code);
      }
    });
    return Effect.promise(() => {
      endAll();
      return exited;
    }).pipe(
      Effect.timeoutOption(endsAtMostAfterItsKill),
      Effect.flatMap(
        Option.match({
          onSome: () => Effect.void,
          onNone: () => Effect.logWarning("A git DM Bench ended did not end in time.", { args }),
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }),
      ),
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: runsAtMost,
      orElse: () =>
        Effect.fail(new GitFailed({ args, missing: false, code: null, stderr: "Ran a minute." })),
    }),
  );

/**
 * Runs `git` in the folder with the arguments and answers what it printed. It is ended, with
 * every process of its process group, after a minute, when it prints more than 64 MB, or when
 * the caller is interrupted, and the run ends once it has, also while a process it started
 * holds its output open, or 5 seconds after it was ended at the latest. Of what it prints as
 * errors, the first 64 KB are kept.
 */
export const git = (
  folder: string,
  args: ReadonlyArray<string>,
  options: GitRun = {},
): Effect.Effect<string, GitFailed> =>
  Effect.map(runGit(folder, args, options, Infinity), ({ out }) => out.toString("utf8"));

/**
 * Runs `git` as `git` does, and reads no more than the first `bytes` of what it prints: once
 * it printed them, it is ended, and the answer says that it was cut.
 */
export const gitReadingAtMost = (
  folder: string,
  args: ReadonlyArray<string>,
  bytes: number,
): Effect.Effect<Printed, GitFailed> => runGit(folder, args, {}, bytes);

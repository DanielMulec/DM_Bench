import { Data, Effect } from "effect";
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

const environment = (index: string | undefined) => ({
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
  ...(index === undefined ? null : { GIT_INDEX_FILE: index }),
});

const outputLimit = 64 * 1024 * 1024;
const runsAtMost = "1 minute";

/** What one `git` run is handed beside its arguments. */
export interface GitRun {
  /** The index file it uses in place of the repository's own. */
  readonly index?: string;
  /** What it reads on its standard input. */
  readonly input?: string;
}

/** What a run printed, and whether that is all of it or it was ended once it printed enough. */
interface Printed {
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
      env: environment(run.index),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Array<Buffer> = [];
    const err: Array<Buffer> = [];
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
    const exited = new Promise<void>((settled) => {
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
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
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
    child.once("close", (code) => {
      if (printedEnough) {
        answer(Effect.succeed({ out: Buffer.concat(out).subarray(0, enough), whole: false }));
        return;
      }
      answer(
        code === 0 && !ended
          ? Effect.succeed({ out: Buffer.concat(out), whole: true })
          : failed(false, ended ? null : code),
      );
    });
    return Effect.promise(() => {
      endAll();
      return exited;
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: runsAtMost,
      orElse: () =>
        Effect.fail(new GitFailed({ args, missing: false, code: null, stderr: "Ran a minute." })),
    }),
  );

/**
 * Runs `git` in the folder with the arguments and answers what it printed. It is ended, with
 * every process it started, after a minute, when it prints more than 64 MB, or when the caller
 * is interrupted, and the run ends only once it has.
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
): Effect.Effect<{ readonly printed: string; readonly whole: boolean }, GitFailed> =>
  Effect.map(runGit(folder, args, {}, bytes), ({ out, whole }) => ({
    printed: out.toString("utf8"),
    whole,
  }));

import { Data, Effect } from "effect";
import { execFile } from "node:child_process";

/** `git` did not run, or ended in failure. */
export class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly args: ReadonlyArray<string>;
  /** Whether no `git` was found on the search path. */
  readonly missing: boolean;
  /** The exit code, or null when `git` did not run or was ended by a signal. */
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
const callersOwn = (name: string) => name.startsWith("GIT_");

const environment = (own: Readonly<Record<string, string>>) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !callersOwn(name) && name !== "LC_ALL"),
  ),
  LC_ALL: "C",
  GIT_AUTHOR_NAME: benchIdentity.name,
  GIT_AUTHOR_EMAIL: benchIdentity.email,
  GIT_COMMITTER_NAME: benchIdentity.name,
  GIT_COMMITTER_EMAIL: benchIdentity.email,
  GIT_TERMINAL_PROMPT: "0",
  ...own,
});

const outputLimit = 64 * 1024 * 1024;

/**
 * Runs `git` in the folder with the arguments and answers what it printed. `index` names the
 * index file it uses in place of the repository's own. An interrupt ends the process.
 */
export const git = (
  folder: string,
  args: ReadonlyArray<string>,
  index?: string,
): Effect.Effect<string, GitFailed> =>
  Effect.callback<string, GitFailed>((resume) => {
    const child = execFile(
      "git",
      ["-C", folder, ...settings, ...args],
      {
        env: environment(index === undefined ? {} : { GIT_INDEX_FILE: index }),
        maxBuffer: outputLimit,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resume(Effect.succeed(stdout));
          return;
        }
        const code = typeof error.code === "number" ? error.code : null;
        resume(
          Effect.fail(
            new GitFailed({ args, missing: error.code === "ENOENT", code, stderr: stderr.trim() }),
          ),
        );
      },
    );
    return Effect.sync(() => {
      child.kill("SIGKILL");
    });
  });

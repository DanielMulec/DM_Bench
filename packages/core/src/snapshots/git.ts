import { Data, Duration, Effect, Option } from "effect";
import { spawn } from "node:child_process";

export class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly args: ReadonlyArray<string>;
  /** Whether no `git` was found on the search path. */
  readonly missing: boolean;
  /** The exit code, or null when `git` did not run, was ended by a signal or by its limit. */
  readonly code: number | null;
  readonly stderr: string;
}> {}

export const unreadable = (args: ReadonlyArray<string>, printed: string) =>
  new GitFailed({ args, missing: false, code: 0, stderr: `Unreadable output: ${printed}` });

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

const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

export const isObjectId = (text: string) => objectId.test(text);

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

// Text DM Bench cannot decode as UTF-8 (https://encoding.spec.whatwg.org/#utf-8-decoder) is none.
export const textIn = (bytes: Uint8Array): string | undefined => {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
};

// A capture writes objects and DM Bench's own ref alone; `update-ref` runs the
// `reference-transaction` hook (https://git-scm.com/docs/githooks#_reference_transaction).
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
  ...(run.committedAt === undefined ? null : { GIT_COMMITTER_DATE: `${run.committedAt} +0000` }),
  ...(run.config === undefined ? null : settingsInEnvironment(run.config)),
});

const outputLimit = 64 * 1024 * 1024;
const errorOutputKept = 64 * 1024;
const runsAtMost = "1 minute";
const endsAtMostAfterItsKill = Duration.seconds(5);

export interface GitRun {
  /** The index file it uses in place of the repository's own. */
  readonly index?: string;
  /** What it reads on its standard input. */
  readonly input?: string;
  /** Settings for this run alone, each a key and its value, beside the ones every run has. */
  readonly config?: ReadonlyArray<readonly [string, string]>;
  /** When a commit it makes counts as made, in seconds since 1970. */
  readonly committedAt?: string;
}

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

export const git = (
  folder: string,
  args: ReadonlyArray<string>,
  options: GitRun = {},
): Effect.Effect<string, GitFailed> =>
  Effect.map(runGit(folder, args, options, Infinity), ({ out }) => out.toString("utf8"));

export const gitReadingAtMost = (
  folder: string,
  args: ReadonlyArray<string>,
  bytes: number,
  options: GitRun = {},
): Effect.Effect<Printed, GitFailed> => runGit(folder, args, options, bytes);

// With `--parents`, `rev-list` prints each commit's parents after it on its line, and else the
// commit alone (https://git-scm.com/docs/git-rev-list#_commit_formatting).
export const commitsListed = Effect.fnUntraced(function* (
  folder: string,
  args: ReadonlyArray<string>,
  revisions: ReadonlyArray<string> = [],
) {
  const listing = ["rev-list", ...args];
  const input = revisions.map((revision) => `${revision}\n`).join("");
  const printed = yield* git(folder, listing, { input });
  const rows = (yield* recordsOf(listing, printed, "\n")).map((line) => line.split(" "));
  return rows.flat().every(isObjectId)
    ? new Map(rows.map(([commit = "", ...parents]) => [commit, parents]))
    : yield* unreadable(listing, printed);
});

const objectIdOf = (args: ReadonlyArray<string>, printed: string) => {
  const id = printed.endsWith("\n") ? printed.slice(0, -1) : printed;
  return isObjectId(id) ? Effect.succeed(id) : Effect.fail(unreadable(args, printed));
};

export const objectIdPrinted = (folder: string, args: ReadonlyArray<string>, run: GitRun = {}) =>
  Effect.flatMap(git(folder, args, run), (printed) => objectIdOf(args, printed));

// `rev-parse --verify --quiet` ends with 1 and says nothing where a name stands for no commit
// (https://git-scm.com/docs/git-rev-parse); any other failure tells nothing of the name.
export const commitNamed = (folder: string, name: string) =>
  objectIdPrinted(folder, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).pipe(
    Effect.asSome,
    Effect.catchIf(
      (failed) => failed.code === 1 && failed.stderr === "",
      () => Effect.succeedNone,
    ),
  );

export interface CommitToMake {
  readonly tree: string;
  readonly parents: ReadonlyArray<string>;
  readonly message: string;
  /** In seconds since 1970, where it is not to count as made now. */
  readonly madeAt?: string;
}

export const treeCommitted = (folder: string, { madeAt, message, parents, tree }: CommitToMake) =>
  objectIdPrinted(
    folder,
    [
      "commit-tree",
      "--no-gpg-sign",
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      message,
      tree,
    ],
    madeAt === undefined ? {} : { committedAt: madeAt },
  );

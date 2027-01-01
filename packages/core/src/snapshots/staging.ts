import { Data, Effect } from "effect";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";

import { git, gitReadingAtMost, recordsOf } from "./git.ts";
import type { GitRun, GitFailed } from "./git.ts";

class NothingTracked extends Data.TaggedError("NothingTracked")<{
  readonly folder: string;
}> {}

export interface Staging {
  readonly folder: string;
  /** The folder's path from the work tree's top, ending in `/`; empty at the top. */
  readonly prefix: string;
  /** Pathspecs of what is not staged. */
  readonly excluded: ReadonlyArray<string>;
  readonly run: GitRun;
}

// T3 Code's limits (#115).
const untrackedReadAtMost = 16 * 1024 * 1024;
const foldersLookedAtMost = 64;
const recoveryTakesAtMost = "5 seconds";

// `check-ignore` exits with 1 where no path is ignored, and with `--no-index` also tells of one
// that holds tracked files (https://git-scm.com/docs/git-check-ignore). The folder is asked for by
// its name from the one above: an empty line of a `.gitignore` can match `.`.
const isIgnored = ({ folder, prefix }: Staging) =>
  prefix === ""
    ? Effect.succeed(false)
    : git(folder, ["check-ignore", "--no-index", "-z", "--stdin"], {
        input: `../${basename(prefix)}\0`,
      }).pipe(
        Effect.as(true),
        Effect.catchIf(
          ({ code }) => code === 1,
          () => Effect.succeed(false),
        ),
      );

const tracksNothing = ({ folder, run }: Staging) =>
  Effect.map(
    gitReadingAtMost(folder, ["ls-files", "--cached", "-z", "--", "."], 1, run),
    ({ out }) => out.length === 0,
  );

const endedByItself = ({ code }: GitFailed) => code !== null;

const standsAt = (path: string, refused: GitFailed) =>
  Effect.tryPromise({
    try: () =>
      stat(path).then(
        () => true,
        (error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            return false;
          }
          throw error;
        },
      ),
    catch: () => refused,
  });

// Git stages a nested repository by its `HEAD`, which one without a commit does not have (ADR 0033).
const isRepositoryWithoutACommit = (folder: string, refused: GitFailed) =>
  Effect.flatMap(standsAt(join(folder, ".git"), refused), (stands) =>
    stands
      ? git(folder, ["rev-parse", "--verify", "HEAD"]).pipe(
          Effect.as(false),
          Effect.catchIf(endedByItself, () => Effect.succeed(true)),
        )
      : Effect.succeed(false),
  );

const repositoriesWithoutACommit = Effect.fnUntraced(function* (
  { folder, run }: Staging,
  refused: GitFailed,
) {
  const listing = ["ls-files", "--others", "--exclude-standard", "-z", "--", "."];
  const { out, whole } = yield* gitReadingAtMost(folder, listing, untrackedReadAtMost + 1, run);
  if (!whole) {
    return yield* refused;
  }
  const untracked = yield* recordsOf(listing, out.toString("utf8"), "\0");
  const folders = untracked.filter((entry) => entry.endsWith("/"));
  if (folders.length > foldersLookedAtMost) {
    return yield* refused;
  }
  return yield* Effect.filter(folders, (entry) =>
    isRepositoryWithoutACommit(join(folder, entry), refused),
  );
});

// With `--ignore-errors`, `git add` leaves a file it cannot read as the index has it and exits 1
// once it has staged the rest (https://git-scm.com/docs/git-add). Since the temp index starts
// from the user's index, an unreadable tracked file keeps the user's staged version, not HEAD's.
const stagedAgain = Effect.fnUntraced(function* (
  staging: Staging,
  which: string,
  refused: GitFailed,
) {
  const { excluded, folder, run } = staging;
  const leftOut = yield* repositoriesWithoutACommit(staging, refused);
  const pathspecs = [".", ...excluded, ...leftOut.map((entry) => `:(exclude,literal)${entry}`)];
  yield* git(folder, ["add", "--ignore-errors", which, "--", ...pathspecs], run).pipe(
    Effect.catchIf(
      ({ code }) => code === 1,
      () => Effect.void,
    ),
  );
});

export const stageFolder = Effect.fnUntraced(function* (staging: Staging) {
  const { excluded, folder, run } = staging;
  const ignored = yield* isIgnored(staging);
  if (ignored && (yield* tracksNothing(staging))) {
    return yield* new NothingTracked({ folder });
  }
  const which = ignored ? "--update" : "--all";
  yield* git(folder, ["add", which, "--", ".", ...excluded], run).pipe(
    Effect.catchIf(endedByItself, (refused) =>
      stagedAgain(staging, which, refused).pipe(
        Effect.timeoutOrElse({
          duration: recoveryTakesAtMost,
          orElse: () => Effect.fail(refused),
        }),
      ),
    ),
  );
});

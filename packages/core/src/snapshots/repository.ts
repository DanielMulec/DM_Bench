import { Data, Effect } from "effect";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import { git, recordsOf, unreadable } from "./git.ts";
import type { GitFailed } from "./git.ts";

class NotARepository extends Data.TaggedError("NotARepository")<{
  readonly folder: string;
}> {}

/** Where a Working Folder stands in the Git repository it belongs to. */
interface RepositoryOfFolder {
  /** The top of the work tree, as an absolute path. */
  readonly top: string;
  /** The repository's own index file of the work tree, as an absolute path. */
  readonly index: string;
  /** The Working Folder's path from the work tree's top, ending in `/`; empty at the top. */
  readonly prefix: string;
}

/** Whether `git` refused the folder as no folder of a repository's work tree, or as missing. */
export const refusedAsOutsideAWorkTree = (failed: GitFailed) =>
  failed.code === 128 &&
  (failed.stderr.includes("not a git repository") || failed.stderr.includes("cannot change to"));

// `rev-parse` prints one line for each option in their order; `--show-prefix` an empty one at
// the work tree's top (https://git-scm.com/docs/git-rev-parse#Documentation/git-rev-parse.txt---show-prefix).
const discovery = [
  "rev-parse",
  "--is-inside-work-tree",
  "--show-toplevel",
  "--show-prefix",
  "--path-format=absolute",
  "--git-path",
  "index",
];

/**
 * Finds the repository from the Working Folder, so that a subfolder of a work tree and a linked
 * worktree are found as they are.
 */
export const repositoryOf = (folder: string) =>
  Effect.gen(function* () {
    if (!existsSync(folder)) {
      return yield* new NotARepository({ folder });
    }
    const printed = yield* git(folder, discovery).pipe(
      Effect.catchIf(refusedAsOutsideAWorkTree, () => Effect.fail(new NotARepository({ folder }))),
    );
    const lines = printed.split("\n");
    const [inside, top, prefix, index, rest] = lines;
    if (inside === "false") {
      return yield* new NotARepository({ folder });
    }
    return inside === "true" &&
      top !== undefined &&
      isAbsolute(top) &&
      prefix !== undefined &&
      (prefix === "" || prefix.endsWith("/")) &&
      index !== undefined &&
      isAbsolute(index) &&
      rest === "" &&
      lines.length === 5
      ? ({ top, index, prefix } satisfies RepositoryOfFolder)
      : yield* unreadable(discovery, printed);
  });

// A filter named in `.gitattributes` runs the command its `clean` or `process` setting names as
// `git add` reads a file, and with neither set to a command none runs; one marked `required`
// then fails the run (https://git-scm.com/docs/gitattributes#_filter). `git config --null`
// ends each entry with NUL and puts a newline between its key and its value, and exits with 1
// when no key matches (https://git-scm.com/docs/git-config#_options).
const filterSetting = /^filter\.(.+)\.(?:clean|smudge|process|required)$/u;

// A pathspec's `attr` magic matches a file by the value of its `filter` attribute, a value made
// of letters, digits, `-` and `_` (https://git-scm.com/docs/gitglossary, "attr").
const matchableByPathspec = /^[\w-]+$/u;

/** The filters configured for the repository, as a capture leaves them. */
export interface FiltersLeft {
  /** The settings that switch every one of them off. */
  readonly config: ReadonlyArray<readonly [string, string]>;
  /** The pathspecs that leave out the files of each that a pathspec can name. */
  readonly excluded: ReadonlyArray<string>;
}

/**
 * The filters configured for the repository, switched off so that reading the Working Folder
 * runs no command of a filter's, such as Git LFS's, which writes into `.git/lfs`, and with the
 * files they take left out of staging, so that a capture keeps them as the index holds them.
 */
export const filtersOf = (folder: string): Effect.Effect<FiltersLeft, GitFailed> => {
  const listing = ["config", "--null", "--get-regexp", String.raw`^filter\.`];
  return git(folder, listing).pipe(
    Effect.catchIf(
      (failed) => failed.code === 1,
      () => Effect.succeed(""),
    ),
    Effect.flatMap((printed) => recordsOf(listing, printed, "\0")),
    Effect.flatMap((entries) => {
      const keys = entries.map((entry) => entry.split("\n", 1)[0] ?? "");
      if (keys.some((key) => !key.startsWith("filter."))) {
        return Effect.fail(unreadable(listing, entries.join("\0")));
      }
      const names = [...new Set(keys.flatMap((key) => filterSetting.exec(key)?.[1] ?? []))];
      return Effect.succeed({
        config: names.flatMap((name): ReadonlyArray<readonly [string, string]> => [
          [`filter.${name}.clean`, ""],
          [`filter.${name}.process`, ""],
          [`filter.${name}.required`, "false"],
        ]),
        excluded: names.flatMap((name) =>
          matchableByPathspec.test(name) ? [`:(exclude,attr:filter=${name})`] : [],
        ),
      });
    }),
  );
};

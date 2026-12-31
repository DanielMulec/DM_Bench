import { Data, Effect, Option } from "effect";
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { git, GitFailed, recordsOf, unreadable } from "./git.ts";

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

export const physicalPathOf = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

const lookFailed = (error: unknown) =>
  new GitFailed({ args: [], missing: false, code: null, stderr: String(error) });

const tellsOfNothingThere = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

const unlessNothingIsThere = <A>(look: () => A) =>
  Effect.try({
    try: () => {
      try {
        return Option.some(look());
      } catch (error) {
        if (tellsOfNothingThere(error)) {
          return Option.none<A>();
        }
        throw error;
      }
    },
    catch: lookFailed,
  });

const isThere = (path: string) =>
  Effect.map(
    unlessNothingIsThere(() => statSync(path)),
    Option.isSome,
  );

const realPathAt = (path: string) => unlessNothingIsThere(() => realpathSync(path));

// Git finds a repository from a folder by looking for `.git` in it and in each folder above it
// (https://git-scm.com/docs/git#Documentation/git.txt-GITCEILINGDIRECTORIES).
/** None only where no folder on the way up holds a `.git`; it fails where one of them may. */
export const topOfRepositoryAt = Effect.fnUntraced(function* (folder: string) {
  let at = folder;
  let physical = yield* realPathAt(at);
  while (Option.isNone(physical) && dirname(at) !== at) {
    at = dirname(at);
    physical = yield* realPathAt(at);
  }
  let top = Option.getOrElse(physical, () => at);
  while (!(yield* isThere(join(top, ".git")))) {
    if (dirname(top) === top) {
      return Option.none<string>();
    }
    top = dirname(top);
  }
  return Option.some(top);
});

/** Where Git finds the folder's repository: in the folder or, once that is gone, at the top of it. */
export const folderOfItsRepository = (folder: string) =>
  Effect.flatMap(isThere(folder), (stands) =>
    stands ? Effect.succeedSome(folder) : topOfRepositoryAt(folder),
  );

const foundNoRepository = (failed: GitFailed) =>
  failed.code === 128 && failed.stderr.includes("not a git repository");

/**
 * Has a `git` that found no repository from the folder answer `none`. It still fails where a `.git`
 * stands or may stand, as Git says the same of a repository that it may not read.
 */
export const whereNoRepository =
  <A>(folder: string, none: A) =>
  (run: Effect.Effect<A, GitFailed>): Effect.Effect<A, GitFailed> =>
    Effect.catchIf(run, foundNoRepository, (failed) =>
      Effect.flatMap(topOfRepositoryAt(folder), (top) =>
        Option.isNone(top) ? Effect.succeed(none) : Effect.fail(failed),
      ),
    );

const refusedAsMissingOrOutsideAWorkTree = (failed: GitFailed) =>
  foundNoRepository(failed) || (failed.code === 128 && failed.stderr.includes("cannot change to"));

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
      Effect.catchIf(refusedAsMissingOrOutsideAWorkTree, () =>
        Effect.fail(new NotARepository({ folder })),
      ),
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

// A `clean` or `process` command of a filter runs as `git add` reads a file, none when both are
// empty, and a `required` one fails (https://git-scm.com/docs/gitattributes#_filter). `--null` ends
// entries in NUL, keys in `\n`, and exits 1 on none (https://git-scm.com/docs/git-config#_options).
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

import { Effect } from "effect";

import { git, recordsOf } from "./git.ts";
import { diffOptions } from "./list.ts";

export type ParentsByCommit = ReadonlyMap<string, ReadonlyArray<string>>;

const comparedAtOnce = 4;

export const pathsPrinted = Effect.fnUntraced(function* (
  folder: string,
  [command, ...what]: readonly ["diff-tree" | "log", ...ReadonlyArray<string>],
  input: string = "",
) {
  const args = [command, ...diffOptions, "--name-only", ...what];
  return yield* recordsOf(args, yield* git(folder, args, { input }), "\0");
});

// Git knows `--diff-merges=remerge` from 2.36 on
// (https://github.com/git/git/blob/master/Documentation/RelNotes/2.36.0.txt).
const mergesAgain = (version: string) => {
  const [, major, minor] = /^git version (\d+)\.(\d+)/u.exec(version) ?? [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 36);
};

const gitMergesAgain = (folder: string) =>
  git(folder, ["version"]).pipe(
    Effect.map(mergesAgain),
    Effect.orElseSucceed(() => false),
  );

const pathsListedOf = (
  folder: string,
  commits: ReadonlyArray<string>,
  listing: Parameters<typeof pathsPrinted>[1],
) =>
  commits.length === 0
    ? Effect.succeed<ReadonlyArray<string>>([])
    : pathsPrinted(folder, listing, commits.map((commit) => `${commit}\n`).join(""));

const pathsUnlikeTheMergeMadeAgain = (folder: string, merges: ReadonlyArray<string>) =>
  pathsListedOf(folder, merges, [
    "log",
    "--stdin",
    "--no-walk=unsorted",
    "--no-show-signature",
    "--format=",
    "--diff-merges=remerge",
    "--ignore-submodules=none",
    "--no-relative",
  ]);

// `--cc` lists the files in which a merge differs from each of its parents, and `--root` every file
// of a commit without a parent (https://git-scm.com/docs/git-diff-tree).
const pathsUnlikeEveryParent = (folder: string, commits: ReadonlyArray<string>) =>
  pathsListedOf(folder, commits, ["diff-tree", "--stdin", "--no-commit-id", "--root", "--cc"]);

const baseOf = Effect.fnUntraced(function* (folder: string, parents: ReadonlyArray<string>) {
  const args = ["merge-base", "--octopus", ...parents];
  const [base] = yield* git(folder, args).pipe(
    Effect.flatMap((printed) => recordsOf(args, printed, "\n")),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  return base;
});

const pathsSeveralParentsChanged = Effect.fnUntraced(function* (
  folder: string,
  parents: ReadonlyArray<string>,
) {
  const base = yield* baseOf(folder, parents);
  if (base === undefined) {
    return [];
  }
  const changed = yield* Effect.forEach(
    parents,
    (parent) => pathsPrinted(folder, ["diff-tree", base, parent]),
    { concurrency: "unbounded" },
  );
  const seen = new Set<string>();
  return changed.flat().filter((path) => seen.has(path) || !seen.add(path));
});

export const pathsOfCommits = Effect.fnUntraced(function* (
  folder: string,
  commits: ParentsByCommit,
) {
  const hasAMergeOfTwo = [...commits.values()].some((parents) => parents.length === 2);
  const mergingAgain = hasAMergeOfTwo && (yield* gitMergesAgain(folder));
  const madeAgain: Array<string> = [];
  const compared: Array<string> = [];
  const parentsCompared: Array<ReadonlyArray<string>> = [];
  for (const [commit, parents] of commits) {
    if (mergingAgain && parents.length === 2) {
      madeAgain.push(commit);
    } else {
      compared.push(commit);
      if (parents.length > 1) {
        parentsCompared.push(parents);
      }
    }
  }
  const lists = yield* Effect.all(
    [
      pathsUnlikeTheMergeMadeAgain(folder, madeAgain),
      pathsUnlikeEveryParent(folder, compared),
      ...parentsCompared.map((parents) => pathsSeveralParentsChanged(folder, parents)),
    ],
    { concurrency: comparedAtOnce },
  );
  return lists.flat();
});

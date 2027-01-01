import { Effect } from "effect";

import type { SnapshotTaken } from "../shapes.ts";
import { treeBelow } from "./capture.ts";
import { commitsMadeHere } from "./commits-made-here.ts";
import type { MovedHead } from "./commits-made-here.ts";
import { git, recordsOf } from "./git.ts";
import { diffOptions } from "./list.ts";
import { repositoryOf } from "./repository.ts";

// `rev-list --parents --timestamp` prints a commit's date, its id and its parents
// (https://git-scm.com/docs/git-rev-list#_commit_formatting).
const snapshotWithHead = /^(\d+) [0-9a-f]+ ([0-9a-f]+)(?: |$)/u;

const movedHeadBetween = Effect.fnUntraced(function* (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
) {
  const listing = ["rev-list", "--no-walk=unsorted", "--parents", "--timestamp"];
  const printed = yield* git(folder, [...listing, before.commit, after.commit, "--"]);
  const lines = yield* recordsOf(listing, printed, "\n");
  const [, since, from] = snapshotWithHead.exec(lines[0] ?? "") ?? [];
  const [, , to] = snapshotWithHead.exec(lines[1] ?? "") ?? [];
  return since === undefined || from === undefined || to === undefined || from === to
    ? null
    : ({ since, from, to } satisfies MovedHead);
});

const pathsPrinted = Effect.fnUntraced(function* (
  folder: string,
  what: ReadonlyArray<string>,
  input: string = "",
) {
  const args = ["diff-tree", ...diffOptions, "--name-only", ...what];
  return yield* recordsOf(args, yield* git(folder, args, { input }), "\0");
});

const uncommittedIn = Effect.fnUntraced(function* (
  folder: string,
  prefix: string,
  { commit }: SnapshotTaken,
  head: string,
) {
  const committed = prefix === "" ? head : yield* treeBelow(folder, head, prefix);
  return yield* pathsPrinted(folder, [committed, commit]);
});

const commitsLeftBehind = Effect.fnUntraced(function* (folder: string, { from, to }: MovedHead) {
  const listing = ["rev-list", `${to}..${from}`, "--"];
  return yield* recordsOf(listing, yield* git(folder, listing), "\n");
});

// `-m` compares a merge with each of its parents, so that none of its files is missed, and `--root`
// a commit without a parent with nothing (https://git-scm.com/docs/git-diff-tree).
const pathsOfCommits = (folder: string, commits: ReadonlyArray<string>) =>
  commits.length === 0
    ? Effect.succeed<ReadonlyArray<string>>([])
    : pathsPrinted(
        folder,
        ["--stdin", "--no-commit-id", "--root", "-m", "--relative"],
        commits.map((commit) => `${commit}\n`).join(""),
      );

const pathsKept = Effect.fnUntraced(function* (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
) {
  const { prefix } = yield* repositoryOf(folder);
  const moved = yield* movedHeadBetween(folder, before, after);
  if (moved === null) {
    return null;
  }
  const [uncommittedBefore, uncommittedAfter, leftBehind, madeHere] = yield* Effect.all(
    [
      uncommittedIn(folder, prefix, before, moved.from),
      uncommittedIn(folder, prefix, after, moved.to),
      commitsLeftBehind(folder, moved),
      commitsMadeHere(folder, moved),
    ],
    { concurrency: "unbounded" },
  );
  const committed = yield* pathsOfCommits(folder, [...leftBehind, ...madeHere]);
  return new Set([...uncommittedBefore, ...uncommittedAfter, ...committed]);
});

export const pathsNotBroughtIn = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
): Effect.Effect<ReadonlySet<string> | null> =>
  pathsKept(folder, before, after).pipe(
    Effect.catchTags({
      NotARepository: () => Effect.succeed(null),
      GitFailed: (failed) =>
        Effect.as(
          Effect.logWarning("What Git brought in during a Turn could not be told.", failed),
          null,
        ),
    }),
  );

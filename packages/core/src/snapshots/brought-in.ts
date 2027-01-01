import { Effect } from "effect";

import type { SnapshotTaken } from "../shapes.ts";
import { treeBelow } from "./capture.ts";
import { commitsMadeHere } from "./commits-made-here.ts";
import type { MovedHead } from "./commits-made-here.ts";
import { commitsListed, git, isObjectId, recordsOf, unreadable } from "./git.ts";
import { pathsOfCommits, pathsPrinted } from "./paths-of-commits.ts";
import { repositoryOf } from "./repository.ts";

// `rev-list --parents --timestamp` prints a commit's date, its id and its parents
// (https://git-scm.com/docs/git-rev-list#_commit_formatting).
const readSnapshot = (line: string, { commit }: SnapshotTaken) => {
  const [madeAt = "", id, ...parents] = line.split(" ");
  return /^\d+$/u.test(madeAt) && id === commit && parents.every(isObjectId)
    ? { madeAt, head: parents[0] }
    : undefined;
};

const movedHeadBetween = Effect.fnUntraced(function* (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
) {
  const listing = ["rev-list", "--no-walk=unsorted", "--parents", "--timestamp"];
  const printed = yield* git(folder, [...listing, before.commit, after.commit, "--"]);
  const [first = "", second = "", ...more] = yield* recordsOf(listing, printed, "\n");
  const [start, end] = [readSnapshot(first, before), readSnapshot(second, after)];
  if (start === undefined || end === undefined || more.length > 0) {
    return yield* unreadable(listing, printed);
  }
  const [from, to] = [start.head, end.head];
  return from === undefined || to === undefined || from === to
    ? null
    : ({ since: start.madeAt, from, to } satisfies MovedHead);
});

const uncommittedIn = Effect.fnUntraced(function* (
  folder: string,
  prefix: string,
  { commit }: SnapshotTaken,
  head: string,
) {
  const committed = prefix === "" ? head : yield* treeBelow(folder, head, prefix);
  return yield* pathsPrinted(folder, ["diff-tree", committed, commit]);
});

const commitsLeftBehind = (folder: string, { from, to }: MovedHead) =>
  commitsListed(folder, ["--parents", `${to}..${from}`, "--"]);

const below = (prefix: string, paths: ReadonlyArray<string>) =>
  paths.flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : []));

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
  const committed = yield* pathsOfCommits(folder, new Map([...leftBehind, ...madeHere]));
  return new Set([...uncommittedBefore, ...uncommittedAfter, ...below(prefix, committed)]);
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

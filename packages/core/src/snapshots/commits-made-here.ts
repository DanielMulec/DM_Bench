import { Array as Arr, Duration, Effect } from "effect";

import { git, recordsOf, unreadable } from "./git.ts";
import type { GitFailed } from "./git.ts";

// The limits of the spec (#115), which are T3 Code's.
const movesOfHeadRead = 512;
const readingHeadsLogTakesAtMost = Duration.seconds(1);

const commitsAskedForAtOnce = 256;

export interface MovedHead {
  /** In seconds since 1970. */
  readonly since: string;
  readonly from: string;
  readonly to: string;
}

type ParentsByCommit = ReadonlyMap<string, ReadonlyArray<string>>;

interface LoggedMove {
  readonly commit: string;
  readonly reason: string;
}

// Git notes why it moved a ref (https://git-scm.com/docs/git-reflog). These reasons only point it at
// a commit that was there already; any other, also one not known here, counts as making the commit.
const pointsAtACommit = [
  /^$/u,
  /^(?:checkout|reset|branch|clone|fetch)\b/iu,
  /^[^:]*\((?:start|finish|abort|reset)\): /u,
  /^(?:merge|pull|rebase|cherry-pick)\b[^()]*: fast-forward$/iu,
];

const madeItsCommit = ({ reason }: LoggedMove) =>
  !pointsAtACommit.some((pointing) => pointing.test(reason));

const isOfAPush = ({ reason }: LoggedMove) => reason === "update by push";

const commitsOf = (moves: ReadonlyArray<LoggedMove>): ReadonlySet<string> =>
  new Set(moves.map(({ commit }) => commit));

const none: ReadonlySet<string> = new Set();

const linesPrinted = Effect.fnUntraced(function* (
  folder: string,
  args: ReadonlyArray<string>,
  input: ReadonlyArray<string> = [],
) {
  const printed = yield* git(folder, args, { input: input.map((line) => `${line}\n`).join("") });
  return yield* recordsOf(args, printed, "\n");
});

const gainedSince = (
  folder: string,
  { from, since, to }: MovedHead,
): Effect.Effect<ParentsByCommit, GitFailed> =>
  Effect.map(
    linesPrinted(folder, ["rev-list", "--parents", `--max-age=${since}`, `${from}..${to}`, "--"]),
    (lines) =>
      new Map(
        lines.map((line) => {
          const [commit = "", ...parents] = line.split(" ");
          return [commit, parents];
        }),
      ),
  );

const movesLogged = Effect.fnUntraced(function* (
  folder: string,
  { since }: MovedHead,
  which: ReadonlyArray<string>,
  refs: ReadonlyArray<string> = [],
) {
  const onlyMovesSince = `--max-age=${since}`;
  const args = [
    "log",
    "--walk-reflogs",
    "--no-show-signature",
    onlyMovesSince,
    "--format=%H%x00%gs",
    ...which,
  ];
  return (yield* linesPrinted(folder, args, refs)).map((line): LoggedMove => {
    const [commit = "", reason = ""] = line.split("\0");
    return { commit, reason };
  });
});

// `--contains` lists a ref that the commit can be reached from, so the oldest ones find every ref
// (https://git-scm.com/docs/git-for-each-ref#Documentation/git-for-each-ref.txt---containsobject).
const refsHoldingAny = Effect.fnUntraced(function* (
  folder: string,
  commits: ParentsByCommit,
  below: "refs/heads" | "refs/remotes",
) {
  const oldest = [...commits].flatMap(([commit, parents]) =>
    parents.some((parent) => commits.has(parent)) ? [] : [commit],
  );
  const listing = ["for-each-ref", "--format=%(refname)"];
  const listed = yield* Effect.forEach(Arr.chunksOf(oldest, commitsAskedForAtOnce), (some) =>
    linesPrinted(folder, [...listing, ...some.flatMap((commit) => ["--contains", commit]), below]),
  );
  const refs = [...new Set(listed.flat())];
  // U+FFFD stands for bytes that are no UTF-8 (https://encoding.spec.whatwg.org/#utf-8-decoder);
  // Git finds no ref by such a name, so its log would be missed.
  return refs.some((ref) => ref.includes("\uFFFD"))
    ? yield* unreadable(listing, refs.join("\n"))
    : refs;
});

const only = (commits: ParentsByCommit, which: (commit: string) => boolean): ParentsByCommit =>
  new Map([...commits].filter(([commit]) => which(commit)));

const shownMadeByHeadsLog = (folder: string, moved: MovedHead, commits: ParentsByCommit) =>
  commits.size === 0 || commits.size > movesOfHeadRead
    ? Effect.succeed(none)
    : movesLogged(folder, moved, [`--max-count=${movesOfHeadRead}`, "HEAD", "--"]).pipe(
        Effect.timeout(readingHeadsLogTakesAtMost),
        Effect.map((moves) => commitsOf(moves.filter(madeItsCommit))),
        Effect.catch((error) =>
          Effect.as(Effect.logDebug("The log of HEAD was not read on its own.", error), none),
        ),
      );

const fetchedAmong = Effect.fnUntraced(function* (
  folder: string,
  moved: MovedHead,
  commits: ParentsByCommit,
) {
  const refs = yield* refsHoldingAny(folder, commits, "refs/remotes");
  if (refs.length === 0) {
    return none;
  }
  const moves = yield* movesLogged(folder, moved, ["--ignore-missing", "--stdin"], refs);
  const fetched = commitsOf(moves.filter((move) => !isOfAPush(move)));
  if (fetched.size === 0) {
    return none;
  }
  const listing = ["rev-list", `--max-age=${moved.since}`, "--stdin"];
  const ids: ReadonlySet<string> = new Set(
    yield* linesPrinted(folder, listing, [...fetched, `^${moved.from}`]),
  );
  return ids;
});

const broughtInAmong = Effect.fnUntraced(function* (
  folder: string,
  moved: MovedHead,
  commits: ParentsByCommit,
) {
  const fetchedIds = yield* fetchedAmong(folder, moved, commits);
  const fetched = only(commits, (commit) => fetchedIds.has(commit));
  if (fetched.size === 0) {
    return none;
  }
  const branches = yield* refsHoldingAny(folder, fetched, "refs/heads");
  // Without the refs, `--all` leaves the `HEAD` of each worktree
  // (https://git-scm.com/docs/git-rev-list#Documentation/git-rev-list.txt---all).
  const everyHead = ["--exclude=refs/*", "--all", "--ignore-missing", "--stdin"];
  const moves = yield* movesLogged(folder, moved, everyHead, branches);
  const madeHere = commitsOf(moves.filter(madeItsCommit));
  const noLogShowsHowHeadMoved = moves.length === 0;
  return noLogShowsHowHeadMoved
    ? none
    : new Set(only(fetched, (commit) => !madeHere.has(commit)).keys());
});

export const commitsMadeHere = Effect.fnUntraced(function* (folder: string, moved: MovedHead) {
  const gained = yield* gainedSince(folder, moved);
  const shown = yield* shownMadeByHeadsLog(folder, moved, gained);
  const inDoubt = only(gained, (commit) => !shown.has(commit));
  const broughtIn =
    inDoubt.size === 0
      ? none
      : yield* broughtInAmong(folder, moved, inDoubt).pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning("Git's logs did not tell which commits a fetch brought.", error),
              none,
            ),
          ),
        );
  return [...gained.keys()].filter((commit) => !broughtIn.has(commit));
});

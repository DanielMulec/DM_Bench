import { Array as Arr, Duration, Effect } from "effect";

import {
  commitsListed,
  git,
  gitReadingAtMost,
  isObjectId,
  recordsOf,
  textIn,
  unreadable,
} from "./git.ts";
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

// Git notes why it moved a ref as `<command> <arguments> (<step>): <what it did>`
// (https://git-scm.com/docs/git-reflog). A reason not known here counts as making the commit.
const commandsThatMakeNone = new Set(["branch", "checkout", "clone", "fetch", "reset"]);
const commandsThatMayFastForward = new Set(["cherry-pick", "merge", "pull", "rebase"]);
const stepsThatMakeNone = new Set(["abort", "finish", "reset", "start"]);

const foundItsCommitThere = ({ reason }: LoggedMove) => {
  const said = reason.toLowerCase();
  const [action = ""] = said.split(":", 1);
  const [command = ""] = action.split(" ", 1);
  const step = action.endsWith(")") ? action.slice(action.lastIndexOf("(") + 1, -1) : undefined;
  const fastForwarded = said.endsWith(": fast-forward") && !/[()]/u.test(said);
  return (
    said === "" ||
    commandsThatMakeNone.has(command) ||
    (step !== undefined && stepsThatMakeNone.has(step)) ||
    (fastForwarded && commandsThatMayFastForward.has(command))
  );
};

const isOfAPush = ({ reason }: LoggedMove) => reason === "update by push";

const commitsOf = (moves: ReadonlyArray<LoggedMove>): ReadonlySet<string> =>
  new Set(moves.map(({ commit }) => commit));

const none: ReadonlySet<string> = new Set();

const gainedSince = (folder: string, { from, since, to }: MovedHead) =>
  commitsListed(folder, ["--parents", `--max-age=${since}`, `${from}..${to}`, "--"]);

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
  const input = refs.map((ref) => `${ref}\n`).join("");
  const printed = yield* git(folder, args, { input });
  const moves: Array<LoggedMove> = [];
  for (const line of yield* recordsOf(args, printed, "\n")) {
    const [commit = "", reason, ...more] = line.split("\0");
    if (!isObjectId(commit) || reason === undefined || more.length > 0) {
      return yield* unreadable(args, printed);
    }
    moves.push({ commit, reason });
  }
  return moves;
});

const only = (commits: ParentsByCommit, which: (commit: string) => boolean): ParentsByCommit =>
  new Map([...commits].filter(([commit]) => which(commit)));

interface RefsToWalk {
  readonly options: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
}

// `--contains` lists a ref that the commit can be reached from, so the oldest ones find every ref
// (https://git-scm.com/docs/git-for-each-ref#Documentation/git-for-each-ref.txt---containsobject).
// A name that is no UTF-8 would not reach Git again as it was, and Git then walks all of the kind.
const refsHoldingAny = Effect.fnUntraced(function* (
  folder: string,
  commits: ParentsByCommit,
  kind: { readonly below: string; readonly all: string },
): Effect.fn.Return<RefsToWalk, GitFailed> {
  const oldest = new Set(commits.keys());
  for (const [commit, parents] of commits) {
    for (const parent of parents) {
      if (commits.has(parent)) {
        oldest.delete(commit);
      }
    }
  }
  const names = new Set<string>();
  for (const some of Arr.chunksOf(oldest, commitsAskedForAtOnce)) {
    const holding = some.flatMap((commit) => ["--contains", commit]);
    const listing = ["for-each-ref", "--format=%(refname)", ...holding, kind.below];
    const listed = textIn((yield* gitReadingAtMost(folder, listing, Infinity)).out);
    if (listed === undefined) {
      return { options: [kind.all], names: [] };
    }
    for (const name of yield* recordsOf(listing, listed, "\n")) {
      names.add(name);
    }
  }
  return { options: [], names: [...names] };
});

const remoteTracking = { below: "refs/remotes", all: "--remotes" };
const branches = { below: "refs/heads", all: "--branches" };

const shownMadeByHeadsLog = (folder: string, moved: MovedHead, commits: ParentsByCommit) =>
  commits.size === 0 || commits.size > movesOfHeadRead
    ? Effect.succeed(none)
    : movesLogged(folder, moved, [`--max-count=${movesOfHeadRead}`, "HEAD", "--"]).pipe(
        Effect.timeout(readingHeadsLogTakesAtMost),
        Effect.map((moves) => commitsOf(moves.filter((move) => !foundItsCommitThere(move)))),
        Effect.catch((error) =>
          Effect.as(Effect.logDebug("The log of HEAD was not read on its own.", error), none),
        ),
      );

const fetchedAmong = Effect.fnUntraced(function* (
  folder: string,
  moved: MovedHead,
  commits: ParentsByCommit,
) {
  const { names, options } = yield* refsHoldingAny(folder, commits, remoteTracking);
  if (names.length === 0 && options.length === 0) {
    return none;
  }
  const which = [...options, "--ignore-missing", "--stdin"];
  const moves = yield* movesLogged(folder, moved, which, names);
  const fetched = commitsOf(moves.filter((move) => !isOfAPush(move)));
  if (fetched.size === 0) {
    return none;
  }
  const listing = [`--max-age=${moved.since}`, "--stdin"];
  const ids = yield* commitsListed(folder, listing, [...fetched, `^${moved.from}`]);
  return new Set(ids.keys());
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
  const { names, options } = yield* refsHoldingAny(folder, fetched, branches);
  // Without the refs, `--all` leaves the `HEAD` of each worktree
  // (https://git-scm.com/docs/git-rev-list#Documentation/git-rev-list.txt---all).
  const everyHead = ["--exclude=refs/*", "--all", ...options, "--ignore-missing", "--stdin"];
  const moves = yield* movesLogged(folder, moved, everyHead, names);
  const madeHere = commitsOf(moves.filter((move) => !foundItsCommitThere(move)));
  return new Set(only(fetched, (commit) => !madeHere.has(commit)).keys());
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

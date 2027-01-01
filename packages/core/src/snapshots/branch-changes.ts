import { Effect, Option } from "effect";

import { SnapshotTaken } from "../shapes.ts";
import {
  commitNamed,
  git,
  isObjectId,
  objectIdPrinted,
  recordsOf,
  treeCommitted,
  unreadable,
} from "./git.ts";
import type { GitFailed, GitRun } from "./git.ts";
import { movesLogged, movesOfHeadRead, readingHeadsLogTakesAtMost } from "./ref-moves.ts";
import type { LoggedMove } from "./ref-moves.ts";

export type LogOfHead = ReadonlyArray<LoggedMove>;

const movesInSecond = (log: LogOfHead, second: string) => log.filter(({ at }) => at === second);

export const readLogOfHead = (folder: string, head: string): Effect.Effect<LogOfHead> =>
  movesLogged(folder, [`--max-count=${movesOfHeadRead}`, "HEAD", "--"]).pipe(
    Effect.timeout(readingHeadsLogTakesAtMost),
    Effect.map((log) => (log[0]?.commit === head ? log : [])),
    Effect.catch((error) =>
      Effect.as(Effect.logDebug("The log of HEAD was not read for a Snapshot.", error), []),
    ),
  );

const readTo = "Log-Of-Head-Read-To";
const readToInMessage = new RegExp(String.raw`^${readTo}: (\d+) (\d+)$`, "mu");

// The moves of one second have no time of their own, so the next Snapshot finds the newest one this
// one read by its second and by how many of that second it had read, as in T3 Code (#124).
export const lineOnLogOfHead = (log: LogOfHead): string =>
  log[0] === undefined ? "" : `${readTo}: ${log[0].at} ${movesInSecond(log, log[0].at).length}\n`;

interface CapturedBefore {
  readonly tree: string;
  readonly madeAt: string;
  readonly head: string;
  readonly message: string;
}

const readCapturedBefore = Effect.fnUntraced(function* (
  folder: string,
  { commit }: SnapshotTaken,
): Effect.fn.Return<CapturedBefore, GitFailed> {
  const args = ["log", "-1", "--no-show-signature", "--format=%T%x00%ct%x00%P%x00%B", commit, "--"];
  const printed = yield* git(folder, args);
  const [tree = "", madeAt = "", parents = "", message, ...more] = printed.split("\0");
  const [head = ""] = parents.split(" ");
  return isObjectId(tree) && /^\d+$/u.test(madeAt) && message !== undefined && more.length === 0
    ? { tree, madeAt, head, message }
    : yield* unreadable(args, printed);
});

const placeReadTo = (log: LogOfHead, { head, message }: CapturedBefore): number | undefined => {
  const [, second = "", count = ""] = readToInMessage.exec(message) ?? [];
  const mayHoldMoreOfThatSecond = log.length === movesOfHeadRead && log.at(-1)?.at === second;
  if (mayHoldMoreOfThatSecond) {
    return undefined;
  }
  const newestRead = movesInSecond(log, second).at(-Number(count));
  return newestRead?.commit === head ? log.indexOf(newestRead) : undefined;
};

interface BranchChange {
  readonly from: string;
  readonly to: string;
}

const movedToAnotherBranch = ({ reason }: LoggedMove) =>
  reason.startsWith("checkout: moving from ");

const branchChangesSince = (log: LogOfHead, place: number): ReadonlyArray<BranchChange> =>
  log
    .slice(0, place)
    .flatMap((move, at) => {
      const from = log[at + 1]?.commit ?? move.commit;
      return movedToAnotherBranch(move) && from !== move.commit ? [{ from, to: move.commit }] : [];
    })
    .reverse();

// Git prints `:<old mode> <new mode> <old id> <new id> <status>\t<path>` for each file, its path
// quoted where it holds more than ASCII (https://git-scm.com/docs/git-diff-tree#_raw_output_format).
const changedEntry = /^:(\d{6}) (\d{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\t(.+)$/u;
const modeOfASubmodule = "160000";

// A change of branch leaves a submodule's own files as they are
// (https://git-scm.com/docs/git-checkout#Documentation/git-checkout.txt---recurse-submodules).
const entryLandedOn = (line: string): string | undefined => {
  const [, old, mode, id, path] = changedEntry.exec(line) ?? [];
  if (path === undefined) {
    return undefined;
  }
  return old === modeOfASubmodule || mode === modeOfASubmodule ? "" : `${mode} ${id}\t${path}\n`;
};

const entriesLandedOn = Effect.fnUntraced(function* (folder: string, { from, to }: BranchChange) {
  const args = ["-c", "core.quotePath=true", "diff-tree", "-r", "--no-renames", "--relative"];
  const between = [...args, from, to];
  const printed = yield* git(folder, between);
  const entries = (yield* recordsOf(between, printed, "\n")).map(entryLandedOn);
  return entries.includes(undefined) ? yield* unreadable(between, printed) : entries.join("");
});

// Git changes the branch only where no file it replaces has uncommitted work, so each such file is
// the one of the branch landed on (https://git-scm.com/docs/git-checkout). Mode 0 removes a file from
// the index (https://git-scm.com/docs/git-update-index#_using_index_info).
const replayedOnto = Effect.fnUntraced(function* (
  folder: string,
  tree: string,
  changes: ReadonlyArray<BranchChange>,
  run: GitRun,
) {
  const entries = yield* Effect.forEach(changes, (change) => entriesLandedOn(folder, change));
  yield* git(folder, ["read-tree", tree], run);
  yield* git(folder, ["update-index", "--index-info"], { ...run, input: entries.join("") });
  return yield* objectIdPrinted(folder, ["write-tree"], run);
});

// The commit counts as made when the Snapshot before was, since a Turn's own commits are told by being
// newer than where its list starts (#124).
export const startOnTheBranchLandedOn = Effect.fnUntraced(
  function* (folder: string, before: SnapshotTaken, log: LogOfHead, run: GitRun) {
    const captured = yield* readCapturedBefore(folder, before);
    const place = placeReadTo(log, captured);
    const changes = place === undefined ? [] : branchChangesSince(log, place);
    const last = changes.at(-1);
    if (last === undefined) {
      return Option.none<string>();
    }
    const tree = yield* replayedOnto(folder, captured.tree, changes, run);
    if (tree === captured.tree) {
      return Option.none<string>();
    }
    const start = {
      tree,
      parents: [last.to, before.commit],
      message: "DM Bench: a Turn's start on the branch it changed to\n",
      madeAt: captured.madeAt,
    };
    return Option.some(yield* treeCommitted(folder, start));
  },
  Effect.catch((error) =>
    Effect.as(
      Effect.logWarning("A change of branch during a Turn could not be replayed.", error),
      Option.none<string>(),
    ),
  ),
);

const secondParentOf = (folder: string, commit: string) => commitNamed(folder, `${commit}^2`);

// A Snapshot after a change of branch has the Turn's start as its second parent, and that one has the
// Snapshot before it was made from as its own (#124).
export const startOfTurn = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
): Effect.Effect<SnapshotTaken> =>
  Effect.gen(function* () {
    const start = yield* secondParentOf(folder, after.commit);
    if (Option.isNone(start)) {
      return before;
    }
    const madeFrom = yield* secondParentOf(folder, start.value);
    return Option.contains(madeFrom, before.commit)
      ? new SnapshotTaken({ commit: start.value })
      : before;
  }).pipe(
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Where a Turn's list starts could not be told.", error), before),
    ),
  );

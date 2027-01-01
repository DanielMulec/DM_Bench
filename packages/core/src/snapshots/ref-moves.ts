import { Duration, Effect } from "effect";

import { git, isObjectId, recordsOf, unreadable } from "./git.ts";

// The limits of the spec (#115), which are T3 Code's.
export const movesOfHeadRead = 512;
export const readingHeadsLogTakesAtMost = Duration.seconds(1);

export interface LoggedMove {
  readonly commit: string;
  /** In seconds since 1970. */
  readonly at: string;
  readonly reason: string;
}

// With `--date=unix`, `%gd` names an entry of a ref's log by its time, as in `HEAD@{1767300000}`
// (https://git-scm.com/docs/git-log#Documentation/git-log.txt---walk-reflogs).
const timeInItsName = /@\{(\d+)\}$/u;

const moveIn = (line: string): LoggedMove | undefined => {
  const [commit = "", name = "", reason, ...more] = line.split("\0");
  const at = timeInItsName.exec(name)?.[1];
  return isObjectId(commit) && at !== undefined && reason !== undefined && more.length === 0
    ? { commit, at, reason }
    : undefined;
};

export const movesLogged = Effect.fnUntraced(function* (
  folder: string,
  which: ReadonlyArray<string>,
  refs: ReadonlyArray<string> = [],
) {
  const args = [
    "log",
    "--walk-reflogs",
    "--no-show-signature",
    "--date=unix",
    "--format=%H%x00%gd%x00%gs",
    ...which,
  ];
  const input = refs.map((ref) => `${ref}\n`).join("");
  const printed = yield* git(folder, args, { input });
  const moves: Array<LoggedMove> = [];
  for (const line of yield* recordsOf(args, printed, "\n")) {
    const move = moveIn(line);
    if (move === undefined) {
      return yield* unreadable(args, printed);
    }
    moves.push(move);
  }
  return moves;
});

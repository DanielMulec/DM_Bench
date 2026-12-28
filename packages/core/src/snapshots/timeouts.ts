import { Duration } from "effect";

// After two first Snapshots in a row that timed out in one folder, the Host tries none there for
// 5 minutes (#63), as Orca does, which then lets one try through, and pauses again when that
// one times out too (`references/orca/src/main/native-chat/checkpoints/rewind-checkpoint-budget.ts:15-16`,
// `:113-124`).
const timeoutsBeforeAPause = 2;
const pause = Duration.toMillis(Duration.minutes(5));

/** How the first Snapshots of each folder timed out in a row, by the folder's physical path. */
export interface TimeoutStreaks {
  /**
   * Whether a first Snapshot may be tried in the folder at `now`, and if so, counts it as tried:
   * not while two or more in a row timed out, the last of them, or the last one let through,
   * less than 5 minutes ago. Once the pause is over, one is let through, and the others wait 5
   * minutes more from then, unless it finishes in time.
   */
  readonly mayTry: (folder: string, now: number) => boolean;
  /** Counts a first Snapshot that timed out at `now`. */
  readonly timedOut: (folder: string, now: number) => void;
  /** Ends the streak, as a first Snapshot finished in time. */
  readonly finished: (folder: string) => void;
}

/** No timeout counted yet in any folder. */
export const makeTimeoutStreaks = (): TimeoutStreaks => {
  const streaks = new Map<string, { readonly count: number; readonly lastAt: number }>();
  return {
    mayTry: (folder, now) => {
      const streak = streaks.get(folder);
      if (streak === undefined || streak.count < timeoutsBeforeAPause) {
        return true;
      }
      if (now - streak.lastAt >= pause) {
        streaks.set(folder, { count: streak.count, lastAt: now });
        return true;
      }
      return false;
    },
    timedOut: (folder, now) => {
      streaks.set(folder, { count: (streaks.get(folder)?.count ?? 0) + 1, lastAt: now });
    },
    finished: (folder) => {
      streaks.delete(folder);
    },
  };
};

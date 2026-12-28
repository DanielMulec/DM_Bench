import { Duration } from "effect";

// After two first Snapshots in a row timed out in one folder, the Host tries none there for 5
// minutes (#63), then lets one through and pauses again if it times out too, as Orca does
// (`references/orca/src/main/native-chat/checkpoints/rewind-checkpoint-budget.ts:15-16,113-124`).
const timeoutsBeforeAPause = 2;
const pause = Duration.toMillis(Duration.minutes(5));

/** How the first Snapshots of each folder timed out in a row, by the folder's physical path. */
export interface TimeoutStreaks {
  /**
   * Whether a first Snapshot may be tried in the folder at `now`, counting it as tried if so: not
   * while two or more in a row timed out, the last of them or the last let through under 5 minutes
   * ago. Past the pause, one is let through, and the rest wait 5 minutes more unless it finishes.
   */
  readonly mayTry: (folder: string, now: number) => boolean;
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

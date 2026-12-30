import { Duration } from "effect";

const pause = Duration.toMillis(Duration.minutes(5));
const atOnce = Number.NEGATIVE_INFINITY;

/** Which folders the Host tries no first Snapshot in for now, by the folder's physical path. */
export interface FirstSnapshotPauses {
  /**
   * Whether a first Snapshot may be tried in the folder at `now`. After a pause a yes begins the
   * next one, so that a single try goes through, and the rest wait unless it finishes in time.
   */
  readonly mayTry: (folder: string, now: number) => boolean;
  /** The second timeout in a row, and each after it, pauses the folder for 5 minutes from `now`. */
  readonly timedOut: (folder: string, now: number) => void;
  /** Ends the folder's pause and forgets its timeouts, as a first Snapshot finished in time. */
  readonly finished: (folder: string) => void;
}

/** No folder timed out yet. */
export const makeFirstSnapshotPauses = (): FirstSnapshotPauses => {
  // Since when each folder whose last first Snapshot timed out may be tried again: at once after
  // one timeout, after a pause from the second on, as in Orca (#63).
  const triedAgainFrom = new Map<string, number>();
  return {
    mayTry: (folder, now) => {
      const from = triedAgainFrom.get(folder) ?? atOnce;
      const may = now >= from;
      if (may && from !== atOnce) {
        triedAgainFrom.set(folder, now + pause);
      }
      return may;
    },
    timedOut: (folder, now) => {
      triedAgainFrom.set(folder, triedAgainFrom.has(folder) ? now + pause : atOnce);
    },
    finished: (folder) => {
      triedAgainFrom.delete(folder);
    },
  };
};

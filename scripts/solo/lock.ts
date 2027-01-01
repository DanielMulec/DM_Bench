import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { writeNewFile } from "../replace-file.ts";

const reportEveryMillis = 30_000;
const pollMillis = 1000;
const unnamedForMillis = 10_000;

const hasCode = (error: unknown, ...codes: ReadonlyArray<string>): boolean =>
  error instanceof Error && "code" in error && codes.includes(String(error.code));

const holderFileIn = (lock: string): string => join(lock, "pid");

const noProcess = "no process";

const namedIn = (lock: string): number | typeof noProcess | undefined => {
  try {
    const pid = Number(readFileSync(holderFileIn(lock), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : noProcess;
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
};

/** The process id in the lock, or undefined while it names none. */
export const holderOf = (lock: string): number | undefined => {
  const named = namedIn(lock);
  return named === noProcess ? undefined : named;
};

/** When the lock was taken, in milliseconds since 1970, or undefined when it is free. */
export const takenAt = (lock: string): number | undefined =>
  statSync(lock, { throwIfNoEntry: false })?.mtimeMs;

/**
 * Names `pid` as the holder of a lock its folder was made for. False where the lock names another by
 * then, or was taken from under a maker that had stood still.
 */
export const nameHolder = (lock: string, pid: number): boolean => {
  const written = `${lock}.pid-${pid}-${randomUUID()}`;
  writeNewFile(written, `${pid}\n`);
  try {
    linkSync(written, holderFileIn(lock));
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST", "ENOENT")) {
      return false;
    }
    throw error;
  } finally {
    rmSync(written, { force: true });
  }
};

const take = (lock: string, pid: number): boolean => {
  try {
    mkdirSync(lock);
  } catch (error) {
    if (hasCode(error, "EEXIST")) {
      return false;
    }
    throw error;
  }
  return nameHolder(lock, pid);
};

const removeFolderUnlessNamed = (lock: string): void => {
  try {
    rmdirSync(lock);
  } catch (error) {
    if (!hasCode(error, "ENOENT", "ENOTEMPTY", "EEXIST")) {
      throw error;
    }
  }
};

const removeWithName = (lock: string): void => {
  rmSync(holderFileIn(lock), { force: true });
  removeFolderUnlessNamed(lock);
};

/** Gives the lock back, unless another process holds it. */
export const release = (lock: string, pid: number): void => {
  if (holderOf(lock) === pid) {
    removeWithName(lock);
  }
};

/** What a try for the lock uses of the world. */
export interface Trying {
  readonly now: () => number;
  readonly isRunning: (pid: number) => boolean;
}

/** The clock and the processes of this machine. */
export const thisMachine: Trying = {
  now: () => performance.timeOrigin + performance.now(),
  isRunning: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return !hasCode(error, "ESRCH");
    }
  },
};

const clearingOfLeftBehind = (
  lock: string,
  { isRunning, now }: Trying,
): (() => void) | undefined => {
  const named = namedIn(lock);
  if (typeof named === "number") {
    return isRunning(named) ? undefined : () => removeWithName(lock);
  }
  const taken = takenAt(lock);
  if (taken === undefined || now() - taken <= unnamedForMillis) {
    return undefined;
  }
  return () => (named === undefined ? removeFolderUnlessNamed(lock) : removeWithName(lock));
};

/**
 * Takes the lock for `pid` where it is free or left behind, and says whether it did. Only the holder
 * of a second lock beside it, taken by the same rules, clears one left behind, and looks again first:
 * so none clears the lock of a holder that came since.
 */
export const tryToTake = (lock: string, pid: number, trying: Trying): boolean => {
  if (take(lock, pid)) {
    return true;
  }
  const clearingLock = `${lock}.clearing`;
  if (clearingOfLeftBehind(lock, trying) === undefined || !tryToTake(clearingLock, pid, trying)) {
    return false;
  }
  try {
    clearingOfLeftBehind(lock, trying)?.();
    return take(lock, pid);
  } finally {
    release(clearingLock, pid);
  }
};

/** What waiting for the lock uses of the world. */
export interface Waiting extends Trying {
  readonly sleep: (millis: number, signal: AbortSignal | undefined) => Promise<void>;
  /** Told at once and then every 30 seconds while another process holds the lock. */
  readonly report: () => void | Promise<void>;
}

/**
 * Waits for the lock and takes it for `pid`. The lock is a folder with the holder's id in its `pid`
 * file; one whose holder has ended, or that names none for ten seconds, is taken over. Throws the
 * signal's reason, without the lock, once the signal is aborted.
 */
export const acquire = async (
  lock: string,
  pid: number,
  waiting: Waiting,
  signal?: AbortSignal,
): Promise<void> => {
  let reportedAt: number | undefined;
  signal?.throwIfAborted();
  while (!tryToTake(lock, pid, waiting)) {
    const now = waiting.now();
    if (reportedAt === undefined || now - reportedAt >= reportEveryMillis) {
      reportedAt = now;
      await waiting.report();
    }
    await waiting.sleep(pollMillis, signal);
    signal?.throwIfAborted();
  }
};

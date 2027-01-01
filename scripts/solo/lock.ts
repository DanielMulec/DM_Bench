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

export const holderOf = (lock: string): number | undefined => {
  const named = namedIn(lock);
  return named === noProcess ? undefined : named;
};

export const takenAt = (lock: string): number | undefined =>
  statSync(lock, { throwIfNoEntry: false })?.mtimeMs;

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

export const release = (lock: string, pid: number): void => {
  if (holderOf(lock) === pid) {
    removeWithName(lock);
  }
};

export interface Trying {
  readonly now: () => number;
  readonly isRunning: (pid: number) => boolean;
}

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

export interface Waiting extends Trying {
  readonly sleep: (millis: number, signal: AbortSignal | undefined) => Promise<void>;
  /** Told at once and then every 30 seconds while another process holds the lock. */
  readonly report: () => void | Promise<void>;
}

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

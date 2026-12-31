import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const reportEveryMillis = 30_000;
const pollMillis = 1000;
const unnamedForMillis = 10_000;

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const holderFileIn = (lock: string): string => join(lock, "pid");

/** The process id in the lock, or undefined while it names none. */
export const holderOf = (lock: string): number | undefined => {
  try {
    const pid = Number(readFileSync(holderFileIn(lock), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  }
};

/** When the lock was taken, in milliseconds since 1970, or undefined when it is free. */
export const takenAt = (lock: string): number | undefined =>
  statSync(lock, { throwIfNoEntry: false })?.mtimeMs;

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasCode(error, "ESRCH");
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
  writeFileSync(holderFileIn(lock), `${pid}\n`);
  return true;
};

const isLeftBehind = (lock: string, now: number): boolean => {
  const holder = holderOf(lock);
  const taken = takenAt(lock);
  if (holder !== undefined) {
    return !isRunning(holder);
  }
  return taken !== undefined && now - taken > unnamedForMillis;
};

const removeLeftBehind = (lock: string, pid: number, now: number): void => {
  const aside = `${lock}.left-behind-${pid}`;
  try {
    renameSync(lock, aside);
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return;
    }
    throw error;
  }
  if (!isLeftBehind(aside, now) && !existsSync(lock)) {
    renameSync(aside, lock);
  } else {
    rmSync(aside, { recursive: true, force: true });
  }
};

/** What waiting for the lock uses of the world. */
export interface Waiting {
  readonly now: () => number;
  readonly sleep: (millis: number) => Promise<void>;
  /** Told at once and then every 30 seconds while another process holds the lock. */
  readonly report: () => void | Promise<void>;
}

/**
 * Waits for the lock and takes it for `pid`. The lock is a folder with the holder's id in its `pid`
 * file; one whose holder has ended, or that names none for ten seconds, is taken over.
 */
export const acquire = async (lock: string, pid: number, waiting: Waiting): Promise<void> => {
  let reportedAt: number | undefined;
  while (!take(lock, pid)) {
    const now = waiting.now();
    if (isLeftBehind(lock, now)) {
      removeLeftBehind(lock, pid, now);
      continue;
    }
    if (reportedAt === undefined || now - reportedAt >= reportEveryMillis) {
      reportedAt = now;
      await waiting.report();
    }
    await waiting.sleep(pollMillis);
  }
};

/** Gives the lock back, unless another process holds it. */
export const release = (lock: string, pid: number): void => {
  if (holderOf(lock) === pid) {
    rmSync(lock, { recursive: true, force: true });
  }
};

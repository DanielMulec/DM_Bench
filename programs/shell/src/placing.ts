import {
  constants,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";

import { installedApp } from "./installed-app.ts";

/**
 * DM Bench's own folder inside the install folder. No entry directly in it has a name that ends
 * in `.app`, so that macOS never finds a second app with the Installed Copy's bundle id there.
 */
export const hiddenFolderName = ".dm-bench";

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const unfinishedPrefix = "new.unfinished-";

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Fails without touching anything when the install folder holds a copy, or anything by its name. */
export const assertNoCopyIn = (installDir: string): void => {
  const target = join(installDir, installedApp.folder);
  if (isThere(target)) {
    throw new Error(
      `${target} is there already, and this script places a first copy only; nothing was changed`,
    );
  }
};

const removedEntirely = (path: string): boolean => {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
};

const removedIfEmpty = (folder: string): boolean => {
  try {
    rmdirSync(folder);
    return true;
  } catch {
    return false;
  }
};

/**
 * Leaves the install folder as it was when it fails: it removes only the entries it made, and
 * the hidden folder only when it made it and it is empty again.
 */
export const placeFirstCopy = (options: {
  readonly packaged: string;
  readonly installDir: string;
  /** Fails when the complete copy is not what was packaged, such as a broken signature. */
  readonly checkCopy: (copy: string) => void;
  /** Why the install was asked to stop, once it was. */
  readonly stopReason: () => string | undefined;
  readonly say: (line: string) => void;
}): string => {
  const { checkCopy, installDir, packaged, say, stopReason } = options;
  assertNoCopyIn(installDir);
  const hidden = join(installDir, hiddenFolderName);
  const target = join(installDir, installedApp.folder);
  const hiddenEntry = lstatSync(hidden, { throwIfNoEntry: false });
  if (hiddenEntry !== undefined && !hiddenEntry.isDirectory()) {
    throw new Error(`${hidden} is no folder`);
  }
  const madeHidden = hiddenEntry === undefined;
  const madeEntries: Array<string> = [];
  let claimedTarget = false;
  try {
    mkdirSync(hidden, { recursive: true });
    const unfinished = mkdtempSync(join(hidden, unfinishedPrefix));
    madeEntries.push(unfinished);
    say(`Copying the packaged app into ${unfinished}.`);
    cpSync(packaged, unfinished, {
      recursive: true,
      // Electron's frameworks hold relative links (#52).
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    say("Checking the copy.");
    checkCopy(unfinished);
    const complete = join(hidden, `new-${basename(unfinished).slice(unfinishedPrefix.length)}`);
    renameSync(unfinished, complete);
    madeEntries.push(complete);
    say(`The copy is complete in ${complete}.`);
    rmSync(packaged, { recursive: true, force: true });
    say(`Removed the packaged app ${packaged}.`);
    const stopped = stopReason();
    if (stopped !== undefined) {
      throw new Error(stopped);
    }
    // `mkdir` fails on any entry of that name, and `rename` replaces an empty folder only:
    // https://pubs.opengroup.org/onlinepubs/9799919799/functions/rename.html
    mkdirSync(target);
    claimedTarget = true;
    renameSync(complete, target);
    say(`Moved the copy into place as ${target}.`);
    return target;
  } catch (error) {
    if (claimedTarget) {
      removedIfEmpty(target);
    }
    const left = madeEntries.filter((entry) => !removedEntirely(entry));
    if (madeHidden) {
      removedIfEmpty(hidden);
    }
    if (left.length > 0) {
      throw new Error(`${reasonOf(error)}; and ${left.join(", ")} could not be removed`, {
        cause: error,
      });
    }
    throw error;
  }
};

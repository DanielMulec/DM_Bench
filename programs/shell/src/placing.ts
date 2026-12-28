import {
  constants,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";

import { installedApp } from "./installed-app.ts";

/**
 * DM Bench's own folder inside the install folder. No entry the install makes directly in it has
 * a name that ends in `.app`, so that macOS never finds a second app with the Installed Copy's
 * bundle id there.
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

/** The copy in place, or why placing failed and what of its own it left in the install folder. */
export type Placing =
  | { readonly placed: string }
  | { readonly failure: string; readonly left: ReadonlyArray<string> };

const isEmptyFolder = (path: string): boolean => {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  return entry !== undefined && entry.isDirectory() && readdirSync(path).length === 0;
};

const removeEntirely = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    return;
  }
};

const removeIfEmpty = (folder: string): void => {
  try {
    rmdirSync(folder);
  } catch {
    return;
  }
};

const rollBack = (made: {
  readonly target: string | undefined;
  readonly copy: string | undefined;
  readonly hidden: string | undefined;
}): ReadonlyArray<string> => {
  if (made.target !== undefined) {
    removeIfEmpty(made.target);
  }
  if (made.copy !== undefined) {
    removeEntirely(made.copy);
  }
  if (made.hidden !== undefined) {
    removeIfEmpty(made.hidden);
  }
  return [
    ...(made.target !== undefined && isEmptyFolder(made.target) ? [made.target] : []),
    ...[made.copy, made.hidden].filter(
      (entry): entry is string => entry !== undefined && isThere(entry),
    ),
  ];
};

/** When it fails, it removes what it made, and names what it could not remove. */
export const placeFirstCopy = async (options: {
  readonly packaged: string;
  readonly installDir: string;
  /** Fails when the complete copy is not what was packaged, such as a broken signature. */
  readonly checkCopy: (copy: string) => Promise<void>;
  /** No copy is moved into place once this names a reason. */
  readonly stopReason: () => string | undefined;
  readonly say: (line: string) => void;
}): Promise<Placing> => {
  const { checkCopy, installDir, packaged, say, stopReason } = options;
  const hidden = join(installDir, hiddenFolderName);
  const target = join(installDir, installedApp.folder);
  const hiddenEntry = lstatSync(hidden, { throwIfNoEntry: false });
  const made: { target?: string; copy?: string; hidden?: string } = {};
  try {
    assertNoCopyIn(installDir);
    if (hiddenEntry !== undefined && !hiddenEntry.isDirectory()) {
      throw new Error(`${hidden} is no folder`);
    }
    if (hiddenEntry === undefined) {
      mkdirSync(hidden);
      made.hidden = hidden;
    }
    const unfinished = mkdtempSync(join(hidden, unfinishedPrefix));
    made.copy = unfinished;
    say(`Copying the packaged app into ${unfinished}.`);
    cpSync(packaged, unfinished, {
      recursive: true,
      // Electron's frameworks hold relative links (#52).
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    say("Checking the copy.");
    await checkCopy(unfinished);
    const complete = join(hidden, `new-${basename(unfinished).slice(unfinishedPrefix.length)}`);
    if (isThere(complete)) {
      throw new Error(`${complete} is there already`);
    }
    renameSync(unfinished, complete);
    made.copy = complete;
    say(`The copy is complete in ${complete}.`);
    rmSync(packaged, { recursive: true, force: true });
    say(`Removed the packaged app ${packaged}.`);
    const stopped = stopReason();
    if (stopped !== undefined) {
      throw new Error(stopped);
    }
    mkdirSync(target);
    made.target = target;
    renameSync(complete, target);
    say(`Moved the copy into place as ${target}.`);
    return { placed: target };
  } catch (error) {
    return {
      failure: reasonOf(error),
      left: rollBack({ target: made.target, copy: made.copy, hidden: made.hidden }),
    };
  }
};

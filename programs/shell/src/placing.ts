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

import {
  hiddenEntries,
  hiddenFolderName,
  removeReplacedCopies,
  replacedSlotIn,
  swapIn,
} from "./hidden-folder.ts";
import { installedApp } from "./installed-app.ts";

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Fails without touching anything when the install folder holds something by the copy's name that is no folder. */
export const assertPlaceableIn = (installDir: string): void => {
  const target = join(installDir, installedApp.folder);
  const entry = lstatSync(target, { throwIfNoEntry: false });
  if (entry !== undefined && !entry.isDirectory()) {
    throw new Error(`${target} is there and is no app's folder; nothing was changed`);
  }
};

/** What placing did, or why it failed and what of its own it left in the install folder. */
export type Placing =
  | { readonly _tag: "Placed" | "Swapped"; readonly app: string }
  | { readonly _tag: "Staged"; readonly ready: string }
  | { readonly _tag: "Failed"; readonly failure: string; readonly left: ReadonlyArray<string> };

export interface PlacingSteps {
  /** Fails when the complete copy is not what was packaged, such as a broken signature. */
  readonly checkCopy: (copy: string) => Promise<void>;
  /** Whether a process runs whose executable lies inside the app's folder. */
  readonly copyRuns: (app: string) => Promise<boolean>;
  /** Tells macOS to forget an app before it is removed; returns what went wrong, if anything. */
  readonly forget: (app: string) => Promise<string | undefined>;
}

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
  readonly copy?: string | undefined;
  readonly hidden?: string | undefined;
}): ReadonlyArray<string> => {
  if (made.copy !== undefined) {
    removeEntirely(made.copy);
  }
  if (made.hidden !== undefined) {
    removeIfEmpty(made.hidden);
  }
  return [made.copy, made.hidden].filter(
    (entry): entry is string => entry !== undefined && isThere(entry),
  );
};

const moveOntoFreeName = (from: string, to: string): void => {
  mkdirSync(to);
  try {
    renameSync(from, to);
  } catch (error) {
    removeIfEmpty(to);
    throw error;
  }
};

const stageInPlaceOfAnyWaiting = (
  hidden: string,
  complete: string,
  say: (line: string) => void,
): string => {
  const ready = join(hidden, hiddenEntries.ready);
  let setAside: string | undefined;
  if (isThere(ready)) {
    setAside = replacedSlotIn(hidden);
    renameSync(ready, setAside);
  }
  try {
    moveOntoFreeName(complete, ready);
  } catch (error) {
    if (setAside !== undefined) {
      renameSync(setAside, ready);
    }
    throw error;
  }
  if (setAside !== undefined) {
    say(`Replaced the copy that waited before; it is at ${setAside} until it is removed.`);
  }
  return ready;
};

const setAsideWaitingCopyOlderThanSwapped = (hidden: string, say: (line: string) => void): void => {
  const ready = join(hidden, hiddenEntries.ready);
  if (!isThere(ready)) {
    return;
  }
  try {
    const slot = replacedSlotIn(hidden);
    renameSync(ready, slot);
    say(`Set aside the copy that waited before, at ${slot}, so that no quit swaps it in.`);
  } catch (error) {
    say(`Could not set aside the copy that waited before in ${ready}: ${reasonOf(error)}`);
  }
};

const removeReplacedCopiesSayingFailures = async (
  hidden: string,
  steps: PlacingSteps,
  say: (line: string) => void,
): Promise<void> => {
  try {
    for (const line of await removeReplacedCopies(hidden, {
      stillRuns: steps.copyRuns,
      forget: steps.forget,
    })) {
      say(line);
    }
  } catch (error) {
    say(`Could not remove the replaced copies in ${hidden}: ${reasonOf(error)}`);
  }
};

/**
 * Places the packaged app: into an empty place, by a swap with a copy that does not run, or
 * beside a running copy to wait for its quit. When it fails, it removes what it made, and names
 * what it could not remove.
 */
export const placeCopy = async (options: {
  readonly packaged: string;
  readonly installDir: string;
  readonly steps: PlacingSteps;
  /** No copy is moved into place once this names a reason. */
  readonly stopReason: () => string | undefined;
  readonly say: (line: string) => void;
}): Promise<Placing> => {
  const { installDir, packaged, say, steps, stopReason } = options;
  const hidden = join(installDir, hiddenFolderName);
  const target = join(installDir, installedApp.folder);
  const hiddenEntry = lstatSync(hidden, { throwIfNoEntry: false });
  const made: { copy?: string | undefined; hidden?: string } = {};
  try {
    assertPlaceableIn(installDir);
    if (hiddenEntry !== undefined && !hiddenEntry.isDirectory()) {
      throw new Error(`${hidden} is no folder`);
    }
    if (hiddenEntry === undefined) {
      mkdirSync(hidden);
      made.hidden = hidden;
    }
    await removeReplacedCopiesSayingFailures(hidden, steps, say);
    const unfinished = mkdtempSync(join(hidden, hiddenEntries.unfinishedPrefix));
    made.copy = unfinished;
    say(`Copying the packaged app into ${unfinished}.`);
    cpSync(packaged, unfinished, {
      recursive: true,
      // Electron's frameworks hold relative links (#52).
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    say("Checking the copy.");
    await steps.checkCopy(unfinished);
    const complete = join(
      hidden,
      `${hiddenEntries.completePrefix}${basename(unfinished).slice(hiddenEntries.unfinishedPrefix.length)}`,
    );
    if (isThere(complete)) {
      throw new Error(`${complete} is there already`);
    }
    renameSync(unfinished, complete);
    made.copy = complete;
    say(`The copy is complete in ${complete}.`);
    const forgetting = await steps.forget(packaged);
    if (forgetting !== undefined) {
      say(forgetting);
    }
    rmSync(packaged, { recursive: true, force: true });
    say(`Removed the packaged app ${packaged}.`);
    const stopped = stopReason();
    if (stopped !== undefined) {
      throw new Error(stopped);
    }
    assertPlaceableIn(installDir);
    if (!isThere(target)) {
      moveOntoFreeName(complete, target);
      say(`Moved the copy into place as ${target}.`);
      return { _tag: "Placed", app: target };
    }
    if (await steps.copyRuns(target)) {
      say(`${target} is running.`);
      const ready = stageInPlaceOfAnyWaiting(hidden, complete, say);
      made.copy = undefined;
      await removeReplacedCopiesSayingFailures(hidden, steps, say);
      return { _tag: "Staged", ready };
    }
    const swap = swapIn({ app: target, newCopy: complete, hidden });
    if (swap._tag === "Failed") {
      throw new Error(swap.reason);
    }
    made.copy = undefined;
    say(`Swapped the copy into place as ${target}.`);
    setAsideWaitingCopyOlderThanSwapped(hidden, say);
    await removeReplacedCopiesSayingFailures(hidden, steps, say);
    return { _tag: "Swapped", app: target };
  } catch (error) {
    return {
      _tag: "Failed",
      failure: reasonOf(error),
      left: rollBack(made),
    };
  }
};

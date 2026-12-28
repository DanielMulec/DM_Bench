import { constants, cpSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import {
  hiddenEntries,
  hiddenFolderName,
  isInstalledCopyBundle,
  isThere,
  reasonOf,
  removeEmptyFolder,
  retireReady,
  swapFailureText,
  swapIn,
} from "./hidden-folder.ts";
import { installedApp } from "./installed-app.ts";
import { removeReplacedCopies } from "./replaced-copies.ts";

/** Fails without touching anything unless the copy's place is free or holds an Installed Copy. */
export const assertPlaceableIn = (installDir: string): void => {
  const target = join(installDir, installedApp.folder);
  if (isThere(target) && !isInstalledCopyBundle(target)) {
    throw new Error(
      `${target} is there and is no app with the bundle id ${installedApp.bundleId}; nothing was changed`,
    );
  }
};

/** What placing did, or why it failed and what of its own it left in the install folder. */
export type Placing =
  | { readonly _tag: "Placed" | "Swapped"; readonly app: string }
  | { readonly _tag: "Staged"; readonly ready: string }
  | {
      readonly _tag: "Failed";
      readonly failure: string;
      readonly left: ReadonlyArray<string>;
      /** A swap whose move back failed too left no copy in place. */
      readonly stranded: boolean;
    };

export interface PlacingSteps {
  /** Fails when the complete copy is not what was packaged, such as a broken signature. */
  readonly checkCopy: (copy: string) => Promise<void>;
  /** Whether a process runs whose executable lies inside the app's folder. */
  readonly copyRuns: (app: string) => Promise<boolean>;
  /** Tells macOS to forget an app before it is removed; returns what went wrong, if anything. */
  readonly forget: (app: string) => Promise<string | undefined>;
}

interface Made {
  copy?: string | undefined;
  hidden?: string;
  /** Where the copy that waited was set aside, to be put back when placing fails. */
  retired?: string | undefined;
  stranded?: boolean;
}

const removeEntirely = (path: string): void => {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    return;
  }
};

const rollBack = (made: Made, hidden: string): ReadonlyArray<string> => {
  const left: Array<string> = [];
  if (made.retired !== undefined) {
    try {
      renameSync(made.retired, join(hidden, hiddenEntries.ready));
    } catch {
      left.push(made.retired);
    }
  }
  if (made.copy !== undefined) {
    removeEntirely(made.copy);
  }
  if (made.hidden !== undefined) {
    removeEmptyFolder(made.hidden);
  }
  return [
    ...left,
    ...[made.copy, made.hidden].filter(
      (entry): entry is string => entry !== undefined && isThere(entry),
    ),
  ];
};

const moveOntoFreeName = (from: string, to: string): void => {
  mkdirSync(to);
  try {
    renameSync(from, to);
  } catch (error) {
    removeEmptyFolder(to);
    throw error;
  }
};

const copyToComplete = async (
  packaged: string,
  hidden: string,
  made: Made,
  steps: PlacingSteps,
  say: (line: string) => void,
): Promise<string> => {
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
  return complete;
};

const commit = async (
  target: string,
  hidden: string,
  complete: string,
  made: Made,
  steps: PlacingSteps,
): Promise<Exclude<Placing, { _tag: "Failed" }>> => {
  const placeIsFree = !isThere(target);
  const runs = !placeIsFree && (await steps.copyRuns(target));
  made.retired = retireReady(hidden);
  if (placeIsFree) {
    moveOntoFreeName(complete, target);
    return { _tag: "Placed", app: target };
  }
  if (runs) {
    const ready = join(hidden, hiddenEntries.ready);
    renameSync(complete, ready);
    return { _tag: "Staged", ready };
  }
  const swap = swapIn({ app: target, newCopy: complete, hidden });
  if (swap._tag !== "Swapped") {
    made.stranded = swap._tag === "Stranded";
    throw new Error(swapFailureText(swap, target));
  }
  return { _tag: "Swapped", app: target };
};

const sayCommitted = (
  placing: Exclude<Placing, { _tag: "Failed" }>,
  say: (line: string) => void,
) => {
  switch (placing._tag) {
    case "Placed":
      say(`Moved the copy into place as ${placing.app}.`);
      return;
    case "Staged":
      say(`The copy waits in ${placing.ready}, since a copy runs.`);
      return;
    case "Swapped":
      say(`Swapped the copy into place as ${placing.app}.`);
  }
};

/**
 * Places the packaged app: into a free place, by a swap with a copy that does not run, or beside
 * a running copy to wait for its quit. When it fails, the install folder is as it was, apart from
 * what it names as left.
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
  const made: Made = {};
  let placing: Exclude<Placing, { _tag: "Failed" }>;
  try {
    assertPlaceableIn(installDir);
    if (hiddenEntry !== undefined && !hiddenEntry.isDirectory()) {
      throw new Error(`${hidden} is no folder`);
    }
    if (hiddenEntry === undefined) {
      mkdirSync(hidden);
      made.hidden = hidden;
    }
    const complete = await copyToComplete(packaged, hidden, made, steps, say);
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
    placing = await commit(target, hidden, complete, made, steps);
  } catch (error) {
    return {
      _tag: "Failed",
      failure: reasonOf(error),
      left: rollBack(made, hidden),
      stranded: made.stranded === true,
    };
  }
  sayCommitted(placing, say);
  try {
    const lines = await removeReplacedCopies({
      app: target,
      hidden,
      stillRuns: steps.copyRuns,
      forget: steps.forget,
    });
    for (const line of lines) {
      say(line);
    }
  } catch (error) {
    say(`Could not remove the replaced copies in ${hidden}: ${reasonOf(error)}`);
  }
  return placing;
};

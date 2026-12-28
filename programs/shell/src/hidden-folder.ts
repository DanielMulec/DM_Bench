import { lstatSync, mkdtempSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";

import { installedApp } from "./installed-app.ts";

/**
 * DM Bench's own folder inside the install folder. No entry the install or the Shell makes
 * directly in it has a name that ends in `.app`, so that macOS never finds a second app with the
 * Installed Copy's bundle id there.
 */
export const hiddenFolderName = ".dm-bench";

export const hiddenEntries = {
  unfinishedPrefix: "new.unfinished-",
  completePrefix: "new-",
  /** The complete new copy that waits for the Installed Copy's quit. */
  ready: "ready",
  replacedPrefix: "replaced-",
} as const;

export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isThere = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false }) !== undefined;

export const isRealFolder = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

export const removeEmptyFolder = (folder: string): void => {
  try {
    rmdirSync(folder);
  } catch {
    return;
  }
};

// electron-builder writes the packaged app's Info.plist as XML, by the `plist` package's `build`:
// https://github.com/electron-userland/electron-builder/blob/master/packages/app-builder-lib/src/util/plist.ts
const bundleIdOfPlist = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/u;

/** Whether the folder is a Mac app whose Info.plist names the Installed Copy's bundle id. */
export const isInstalledCopyBundle = (folder: string): boolean => {
  if (!isRealFolder(folder)) {
    return false;
  }
  try {
    const plist = readFileSync(join(folder, "Contents/Info.plist"), "utf8");
    return bundleIdOfPlist.exec(plist)?.[1] === installedApp.bundleId;
  } catch {
    return false;
  }
};

const replacedSlotIn = (hidden: string): string =>
  mkdtempSync(join(hidden, hiddenEntries.replacedPrefix));

/** Moves a copy that waits out of the way under a replaced copy's name; undefined when none waits. */
export const retireReady = (hidden: string): string | undefined => {
  const ready = join(hidden, hiddenEntries.ready);
  if (!isThere(ready)) {
    return undefined;
  }
  let slot: string | undefined;
  try {
    slot = replacedSlotIn(hidden);
    renameSync(ready, slot);
    return slot;
  } catch (error) {
    if (slot !== undefined) {
      removeEmptyFolder(slot);
    }
    throw new Error(`the copy that waited in ${ready} could not be set aside: ${reasonOf(error)}`, {
      cause: error,
    });
  }
};

/** Stranded: the second rename and the move back failed, so no app is in place. */
export type Swap =
  | { readonly _tag: "Swapped"; readonly replaced: string }
  | { readonly _tag: "Untouched"; readonly reason: string }
  | { readonly _tag: "MovedBack"; readonly reason: string }
  | { readonly _tag: "Stranded"; readonly reason: string; readonly oldCopy: string };

/** Moves the app into the hidden folder and the new copy into the app's place. */
export const swapIn = (given: {
  readonly app: string;
  readonly newCopy: string;
  readonly hidden: string;
  readonly rename?: (from: string, to: string) => void;
}): Swap => {
  const { app, hidden, newCopy, rename = renameSync } = given;
  let replaced: string;
  try {
    replaced = replacedSlotIn(hidden);
  } catch (error) {
    return { _tag: "Untouched", reason: `no room was made in ${hidden}: ${reasonOf(error)}` };
  }
  try {
    rename(app, replaced);
  } catch (error) {
    removeEmptyFolder(replaced);
    return { _tag: "Untouched", reason: `${app} could not be moved aside: ${reasonOf(error)}` };
  }
  try {
    rename(newCopy, app);
  } catch (error) {
    const reason = `${newCopy} could not be moved into place: ${reasonOf(error)}`;
    try {
      rename(replaced, app);
    } catch (undoError) {
      return {
        _tag: "Stranded",
        reason: `${reason}; moving the old copy back failed: ${reasonOf(undoError)}`,
        oldCopy: replaced,
      };
    }
    return { _tag: "MovedBack", reason };
  }
  return { _tag: "Swapped", replaced };
};

/** What a swap that did not happen left, for the log and the script's last line. */
export const swapFailureText = (swap: Exclude<Swap, { _tag: "Swapped" }>, app: string): string => {
  switch (swap._tag) {
    case "Untouched":
      return `the old copy stays as it was: ${swap.reason}`;
    case "MovedBack":
      return `the old copy was moved back into its place: ${swap.reason}`;
    case "Stranded":
      return `no copy is at ${app}, and the old copy is kept at ${swap.oldCopy}: ${swap.reason}`;
  }
};

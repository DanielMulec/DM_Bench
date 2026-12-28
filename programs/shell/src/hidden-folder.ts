import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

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

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isRealFolder = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** An empty folder of a name of its own, onto which a rename moves a folder. */
export const replacedSlotIn = (hidden: string): string =>
  mkdtempSync(join(hidden, hiddenEntries.replacedPrefix));

const removeEmptySlot = (slot: string): void => {
  try {
    rmdirSync(slot);
  } catch {
    return;
  }
};

export type Swap =
  | { readonly _tag: "Swapped"; readonly replaced: string }
  | { readonly _tag: "Failed"; readonly reason: string };

/**
 * Two renames inside one install folder: the app into the hidden folder, then the new copy into
 * the app's place. When the second fails, the first is undone.
 */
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
    return { _tag: "Failed", reason: `no room was made in ${hidden}: ${reasonOf(error)}` };
  }
  try {
    rename(app, replaced);
  } catch (error) {
    removeEmptySlot(replaced);
    return { _tag: "Failed", reason: `${app} could not be moved aside: ${reasonOf(error)}` };
  }
  try {
    rename(newCopy, app);
  } catch (error) {
    const reason = `${newCopy} could not be moved into place: ${reasonOf(error)}`;
    try {
      rename(replaced, app);
    } catch (undoError) {
      return {
        _tag: "Failed",
        reason: `${reason}; moving the old copy back failed too, and it is at ${replaced}: ${reasonOf(undoError)}`,
      };
    }
    return { _tag: "Failed", reason: `${reason}; the old copy was moved back` };
  }
  return { _tag: "Swapped", replaced };
};

// Electron's own `fs` takes an `.asar` file for a folder, which `rm` then cannot remove; its
// `original-fs` does not: https://www.electronjs.org/docs/latest/tutorial/asar-archives#treating-an-asar-archive-as-a-normal-file
const hasPromisesRm = (
  value: unknown,
): value is { readonly promises: { readonly rm: typeof rm } } =>
  typeof value === "object" &&
  value !== null &&
  "promises" in value &&
  typeof value.promises === "object" &&
  value.promises !== null &&
  "rm" in value.promises &&
  typeof value.promises.rm === "function";

const rmSeeingAsarAsFile = (): typeof rm => {
  let original: unknown;
  try {
    original = createRequire(import.meta.url)("original-fs");
  } catch {
    return rm;
  }
  return hasPromisesRm(original) ? original.promises.rm : rm;
};

const lsregister =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const execFileWithin = promisify(execFile);

/** Removes an app from macOS's Launch Services before it goes, so that none of it is known after. */
export const forgetApp = async (app: string): Promise<string | undefined> => {
  if (process.platform !== "darwin") {
    return undefined;
  }
  try {
    await execFileWithin(lsregister, ["-u", app], { timeout: 30_000, killSignal: "SIGKILL" });
    return undefined;
  } catch (error) {
    // -10814 is kLSApplicationNotFoundErr, for an app Launch Services does not know:
    // https://developer.apple.com/documentation/coreservices/klsapplicationnotfounderr
    return reasonOf(error).includes(": -10814")
      ? undefined
      : `Launch Services could not forget ${app}: ${reasonOf(error)}`;
  }
};

/**
 * Removes each replaced copy from the hidden folder, after Launch Services forgot it, and returns
 * what happened in lines for the log. A copy for which `stillRuns` holds is kept.
 */
export const removeReplacedCopies = async (
  hidden: string,
  given: {
    readonly stillRuns?: (copy: string) => Promise<boolean>;
    readonly forget?: (copy: string) => Promise<string | undefined>;
  } = {},
): Promise<ReadonlyArray<string>> => {
  const { forget = forgetApp, stillRuns = async () => false } = given;
  if (!isRealFolder(hidden)) {
    return [];
  }
  const lines: Array<string> = [];
  const replaced = readdirSync(hidden)
    .filter((name) => name.startsWith(hiddenEntries.replacedPrefix))
    .map((name) => join(hidden, name));
  for (const copy of replaced) {
    try {
      if (await stillRuns(copy)) {
        lines.push(`Kept the replaced copy ${copy}: a process runs in it.`);
        continue;
      }
      const forgetting = await forget(copy);
      if (forgetting !== undefined) {
        lines.push(forgetting);
      }
      await rmSeeingAsarAsFile()(copy, { recursive: true, force: true });
      lines.push(`Removed the replaced copy ${copy}.`);
    } catch (error) {
      lines.push(`Could not remove the replaced copy ${copy}: ${reasonOf(error)}`);
    }
  }
  return lines;
};

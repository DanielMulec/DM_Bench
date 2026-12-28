import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

import { hiddenEntries, isInstalledCopyBundle, isRealFolder, reasonOf } from "./hidden-folder.ts";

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

// -10814 is kLSApplicationNotFoundErr, which lsregister prints for an app it does not know:
// https://developer.apple.com/documentation/coreservices/klsapplicationnotfounderr
const notKnown = /: -10814$/mu;

const stderrOf = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "stderr" in error &&
  typeof error.stderr === "string"
    ? error.stderr
    : "";

/** Removes an app from macOS's Launch Services; returns what went wrong, if anything. */
export const forgetApp = async (app: string): Promise<string | undefined> => {
  if (process.platform !== "darwin") {
    return undefined;
  }
  try {
    await execFileWithin(lsregister, ["-u", app], { timeout: 30_000, killSignal: "SIGKILL" });
    return undefined;
  } catch (error) {
    return notKnown.test(stderrOf(error))
      ? undefined
      : `Launch Services could not forget ${app}: ${reasonOf(error)}`;
  }
};

/**
 * Removes each replaced copy in the hidden folder, only while `app` beside it is an Installed
 * Copy, and keeps one a process runs in. Returns what happened, as lines for the log.
 */
export const removeReplacedCopies = async (given: {
  readonly app: string;
  readonly hidden: string;
  readonly stillRuns?: (copy: string) => Promise<boolean>;
  readonly forget?: (copy: string) => Promise<string | undefined>;
}): Promise<ReadonlyArray<string>> => {
  const { app, forget = forgetApp, hidden, stillRuns = async () => false } = given;
  if (!isRealFolder(hidden)) {
    return [];
  }
  const replaced = readdirSync(hidden)
    .filter((name) => name.startsWith(hiddenEntries.replacedPrefix))
    .map((name) => join(hidden, name));
  if (replaced.length === 0) {
    return [];
  }
  if (!isInstalledCopyBundle(app)) {
    return [`Kept the replaced copies in ${hidden}: no Installed Copy is at ${app}.`];
  }
  const lines: Array<string> = [];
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

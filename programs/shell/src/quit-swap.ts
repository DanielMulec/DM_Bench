import { basename, dirname, join } from "node:path";

import {
  hiddenEntries,
  hiddenFolderName,
  isInstalledCopyBundle,
  isRealFolder,
  isThere,
  reasonOf,
  swapFailureText,
  swapIn,
} from "./hidden-folder.ts";
import { removeReplacedCopies } from "./replaced-copies.ts";

const appAndHiddenFolderOf = (
  executable: string,
): { readonly app: string; readonly hidden: string } | undefined => {
  const macOS = dirname(executable);
  const contents = dirname(macOS);
  const app = dirname(contents);
  if (basename(macOS) !== "MacOS" || basename(contents) !== "Contents" || !app.endsWith(".app")) {
    return undefined;
  }
  return { app, hidden: join(dirname(app), hiddenFolderName) };
};

const swapReadyIn = (given: {
  readonly afterFailure: boolean;
  readonly executable: string;
  readonly rename?: (from: string, to: string) => void;
}): string | undefined => {
  const place = appAndHiddenFolderOf(given.executable);
  if (place === undefined) {
    return undefined;
  }
  const { app, hidden } = place;
  const ready = join(hidden, hiddenEntries.ready);
  if (!isThere(hidden)) {
    return undefined;
  }
  if (!isRealFolder(hidden)) {
    return `${hidden} is no folder of DM Bench's own, and this quit swaps nothing.`;
  }
  if (!isThere(ready)) {
    return undefined;
  }
  if (!isInstalledCopyBundle(ready)) {
    return `${ready} is no complete Installed Copy, and this quit swaps nothing.`;
  }
  if (given.afterFailure) {
    return `a new copy waits in ${ready}, and a quit after a failure swaps nothing.`;
  }
  const swap = swapIn({
    app,
    newCopy: ready,
    hidden,
    ...(given.rename === undefined ? null : { rename: given.rename }),
  });
  return swap._tag === "Swapped"
    ? `swapped in the new copy from ${ready} as ${app}; the old copy waits in ${swap.replaced} for the next start.`
    : `the new copy in ${ready} was not swapped in: ${swapFailureText(swap, app)}.`;
};

/**
 * At the end of an ordinary quit of a packaged Shell, swaps in the complete new copy that waits
 * beside its own app. Returns the line for the log, or undefined when nothing waits; never throws.
 */
export const swapAtQuit = (given: {
  readonly packaged: boolean;
  readonly afterFailure: boolean;
  readonly executable: string;
  readonly rename?: (from: string, to: string) => void;
}): string | undefined => {
  if (!given.packaged) {
    return undefined;
  }
  try {
    return swapReadyIn(given);
  } catch (error) {
    return `the swap at quit stopped before it moved anything: ${reasonOf(error)}.`;
  }
};

/** At the start of a packaged Shell, removes the copies replaced beside its own app. */
export const cleanUpAtStart = async (given: {
  readonly packaged: boolean;
  readonly executable: string;
  readonly forget?: (copy: string) => Promise<string | undefined>;
}): Promise<ReadonlyArray<string>> => {
  const place = given.packaged ? appAndHiddenFolderOf(given.executable) : undefined;
  if (place === undefined) {
    return [];
  }
  return removeReplacedCopies({
    ...place,
    ...(given.forget === undefined ? null : { forget: given.forget }),
  });
};

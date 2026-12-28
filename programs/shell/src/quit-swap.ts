import { basename, dirname, join } from "node:path";

import {
  forgetApp,
  hiddenEntries,
  hiddenFolderName,
  isRealFolder,
  removeReplacedCopies,
  swapIn,
} from "./hidden-folder.ts";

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

/**
 * At the end of an ordinary quit of a packaged Shell, swaps in the complete new copy that waits
 * beside its own app. Returns the line for the log, or undefined when nothing waits.
 */
export const swapAtQuit = (given: {
  readonly packaged: boolean;
  readonly afterFailure: boolean;
  readonly executable: string;
  readonly rename?: (from: string, to: string) => void;
}): string | undefined => {
  const place = given.packaged ? appAndHiddenFolderOf(given.executable) : undefined;
  if (place === undefined) {
    return undefined;
  }
  const { app, hidden } = place;
  const ready = join(hidden, hiddenEntries.ready);
  if (!isRealFolder(hidden) || !isRealFolder(ready)) {
    return undefined;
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
    : `the new copy in ${ready} was not swapped in, and the old copy stays: ${swap.reason}.`;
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
  return removeReplacedCopies(place.hidden, { forget: given.forget ?? forgetApp });
};

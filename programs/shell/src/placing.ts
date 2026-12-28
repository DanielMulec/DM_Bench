import { constants, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { installedApp } from "./installed-app.ts";

/**
 * DM Bench's own folder inside the install folder. No name in it ends in `.app`, so that
 * macOS never finds a second app with the Installed Copy's bundle id there.
 */
export const hiddenFolderName = ".dm-bench";

const names = {
  unfinished: "new.unfinished",
  complete: "new",
} as const;

/**
 * Puts the packaged app into the install folder, which holds no copy yet: copied into the hidden
 * folder under a name that marks it unfinished, renamed there once it is complete, and moved into
 * place. The packaged app is removed once the copy is complete.
 */
export const placeFirstCopy = (options: {
  readonly packaged: string;
  readonly installDir: string;
  /** Fails when the complete copy is not what was packaged, such as a broken signature. */
  readonly checkCopy: (copy: string) => void;
  readonly say: (line: string) => void;
}): string => {
  const { checkCopy, installDir, packaged, say } = options;
  const hidden = join(installDir, hiddenFolderName);
  const target = join(installDir, installedApp.folder);
  const unfinished = join(hidden, names.unfinished);
  const complete = join(hidden, names.complete);
  const hiddenWasThere = existsSync(hidden);
  try {
    mkdirSync(hidden, { recursive: true });
    rmSync(unfinished, { recursive: true, force: true });
    rmSync(complete, { recursive: true, force: true });
    say(`Copying the packaged app into ${unfinished}.`);
    cpSync(packaged, unfinished, {
      recursive: true,
      // Electron's frameworks hold relative links (#52).
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    say("Checking the copy.");
    checkCopy(unfinished);
    renameSync(unfinished, complete);
    say(`The copy is complete in ${complete}.`);
    rmSync(packaged, { recursive: true, force: true });
    say(`Removed the packaged app ${packaged}.`);
    if (existsSync(target)) {
      throw new Error(`${target} appeared while the copy was made`);
    }
    renameSync(complete, target);
    say(`Moved the copy into place as ${target}.`);
    return target;
  } catch (error) {
    rmSync(unfinished, { recursive: true, force: true });
    rmSync(complete, { recursive: true, force: true });
    if (!hiddenWasThere && existsSync(hidden) && readdirSync(hidden).length === 0) {
      rmSync(hidden, { recursive: true });
    }
    throw error;
  }
};

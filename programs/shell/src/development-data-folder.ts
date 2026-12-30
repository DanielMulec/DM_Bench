import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { installedDataFolderIn } from "./start-decision.ts";

const isNotThere = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const realPathAsFarAsThere = (path: string): string => {
  const named = resolve(path);
  try {
    return realpathSync.native(named);
  } catch (error) {
    if (!isNotThere(error) || dirname(named) === named) {
      throw error;
    }
    return join(realPathAsFarAsThere(dirname(named)), basename(named));
  }
};

const isAtOrIn = (path: string, folder: string): boolean => {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
};

/**
 * Why a Development Copy does not start on the Data Folder `named`; undefined where it may: it is
 * an absolute path, and under no name the Installed Copy's Data Folder in `home` or a folder in it.
 */
export const refusedDataFolder = (named: string, home: string): string | undefined => {
  if (!isAbsolute(named)) {
    return `--data-folder names no absolute path: "${named}".`;
  }
  return isAtOrIn(realPathAsFarAsThere(named), realPathAsFarAsThere(installedDataFolderIn(home)))
    ? `--data-folder names the Installed Copy's Data Folder: "${named}".`
    : undefined;
};

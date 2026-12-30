import { lstatSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, sep } from "node:path";

import { installedDataFolderIn } from "./start-decision.ts";

const mostLinksMacOSFollows = 32;

const withLinksFollowed = (path: string): string => {
  const { root } = parse(path);
  const ahead = path.split(sep);
  let reached = root;
  let links = 0;
  for (let name = ahead.shift(); name !== undefined; name = ahead.shift()) {
    const next = join(reached, name);
    if (lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink() !== true) {
      reached = next;
      continue;
    }
    links += 1;
    if (links > mostLinksMacOSFollows) {
      throw new TypeError(`--data-folder leads through too many links: "${path}".`);
    }
    const target = readlinkSync(next);
    ahead.unshift(...target.split(sep));
    reached = isAbsolute(target) ? root : reached;
  }
  return reached;
};

const ignoresCase = process.platform === "darwin" || process.platform === "win32";
const nameOf = (path: string): string =>
  ignoresCase ? basename(path).toLowerCase() : basename(path);

const identityOf = (path: string) => statSync(path, { bigint: true, throwIfNoEntry: false });

const areOneFolderOrWouldBe = (one: string, other: string): boolean => {
  const [there, otherThere] = [identityOf(one), identityOf(other)];
  if (there === undefined && otherThere === undefined) {
    return nameOf(one) === nameOf(other) && areOneFolderOrWouldBe(dirname(one), dirname(other));
  }
  return there?.dev === otherThere?.dev && there?.ino === otherThere?.ino;
};

const isAtOrIn = (path: string, folder: string): boolean =>
  areOneFolderOrWouldBe(path, folder) ||
  (dirname(path) !== path && isAtOrIn(dirname(path), folder));

/**
 * The Data Folder `named` for a Development Copy, as the path without links that was checked.
 * Throws where it is no absolute path, or is by any name the Installed Copy's Data Folder in
 * `home` or a folder in it.
 */
export const developmentDataFolder = (named: string, home: string): string => {
  if (!isAbsolute(named)) {
    throw new TypeError(`--data-folder names no absolute path: "${named}".`);
  }
  const dataFolder = withLinksFollowed(named);
  if (isAtOrIn(dataFolder, withLinksFollowed(installedDataFolderIn(home)))) {
    throw new TypeError(`--data-folder names the Installed Copy's Data Folder: "${named}".`);
  }
  return dataFolder;
};

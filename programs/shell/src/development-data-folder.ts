import { lstatSync, readlinkSync, statSync } from "node:fs";
import pathsOfThisSystem, { basename, dirname, isAbsolute } from "node:path";
import type { PlatformPath } from "node:path";

import { installedDataFolderIn } from "./start-decision.ts";

const mostLinksMacOSFollows = 32;

/**
 * `path` with each link followed before a `..` after it, also a link to what is not there.
 * `linkTarget` gives what the link at a path names, or undefined where none is.
 */
export const withLinksFollowed = (
  path: string,
  paths: PlatformPath,
  linkTarget: (path: string) => string | undefined,
): string => {
  const separator = paths.sep === "\\" ? /[\\/]/u : paths.sep;
  const split = (from: string) => {
    const { root } = paths.parse(from);
    return { root, names: from.slice(root.length).split(separator) };
  };
  const { names: ahead, root } = split(path);
  let reached = paths.resolve(root);
  let links = 0;
  for (let name = ahead.shift(); name !== undefined; name = ahead.shift()) {
    const next = paths.join(reached, name);
    const target = linkTarget(next);
    if (target === undefined) {
      reached = next;
      continue;
    }
    links += 1;
    if (links > mostLinksMacOSFollows) {
      throw new TypeError(`--data-folder leads through too many links: "${path}".`);
    }
    const linked = split(target);
    ahead.unshift(...linked.names);
    reached = paths.resolve(reached, linked.root);
  }
  return reached;
};

const linkTargetOnDisk = (path: string): string | undefined =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true
    ? readlinkSync(path)
    : undefined;

const basenameForComparison = (path: string): string => {
  const name = basename(path);
  switch (process.platform) {
    case "darwin":
      return name.normalize("NFC").toLowerCase();
    case "win32":
      return name.toLowerCase();
    default:
      return name;
  }
};

const statIfPresent = (path: string) => statSync(path, { bigint: true, throwIfNoEntry: false });

const areOneFolderOrWouldBe = (one: string, other: string): boolean => {
  const [oneStat, otherStat] = [statIfPresent(one), statIfPresent(other)];
  if (oneStat === undefined && otherStat === undefined) {
    return (
      basenameForComparison(one) === basenameForComparison(other) &&
      areOneFolderOrWouldBe(dirname(one), dirname(other))
    );
  }
  return oneStat?.dev === otherStat?.dev && oneStat?.ino === otherStat?.ino;
};

const isAtOrIn = (path: string, folder: string): boolean =>
  areOneFolderOrWouldBe(path, folder) ||
  (dirname(path) !== path && isAtOrIn(dirname(path), folder));

const linksFollowed = (path: string): string =>
  withLinksFollowed(path, pathsOfThisSystem, linkTargetOnDisk);

/** Whether `path` is by any name the Installed Copy's Data Folder in `home` or in it, there or not. */
export const isInInstalledDataFolder = (path: string, home: string): boolean =>
  isAtOrIn(linksFollowed(path), linksFollowed(installedDataFolderIn(home)));

/**
 * The Data Folder `named` for a Development Copy, as the path without links that was checked.
 * Throws where it is no absolute path, or is by any name the Installed Copy's Data Folder in
 * `home` or a folder in it.
 */
export const developmentDataFolder = (named: string, home: string): string => {
  if (!isAbsolute(named)) {
    throw new TypeError(`--data-folder names no absolute path: "${named}".`);
  }
  const dataFolder = linksFollowed(named);
  if (isInInstalledDataFolder(dataFolder, home)) {
    throw new TypeError(`--data-folder names the Installed Copy's Data Folder: "${named}".`);
  }
  return dataFolder;
};

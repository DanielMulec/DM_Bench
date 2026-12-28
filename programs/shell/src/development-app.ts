import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { writeAppIcon } from "./app-icon.ts";

const shortHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

/**
 * The name and the bundle id of a checkout's Development Copy, its own for each checkout. macOS
 * hands a notification's click to the process that showed it, but brings to the front, or
 * starts, the one app that Launch Services knows by the notification's bundle id (#52).
 */
export const developmentAppIdentity = (
  checkout: string,
): { readonly name: string; readonly bundleId: string } => {
  const folder = basename(checkout);
  const readable = folder
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");
  const fullPathHash = shortHash(checkout).slice(0, 8);
  return {
    name: `DM Bench Development Copy (${folder})`,
    bundleId: `dev.dm-bench.development-copy.${readable || "checkout"}-${fullPathHash}`,
  };
};

const copyRecipeVersion = 3;

const iconFile = "dm-bench-development.icns";

const appFolder = "DM Bench Development Copy.app";

const buildingFolderNamePattern = /\.building-(\d+)$/u;

const toolLimits = { plutil: 10_000, codesign: 120_000 } as const;

const candidateAppBundleOf = (executable: string): string => dirname(dirname(dirname(executable)));

const setPlistString = (plist: string, key: string, value: string): void => {
  execFileSync("plutil", ["-replace", key, "-string", value, plist], {
    stdio: "pipe",
    timeout: toolLimits.plutil,
    killSignal: "SIGKILL",
  });
};

const isPermissionError = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "EPERM";

/**
 * The executable of a checkout's Development Copy, on macOS in an app of its own, made when needed.
 * macOS lets an app notify only under a bundle id its code signature binds; the electron package's
 * Electron.app is signed by its linker alone, so each notification fails (`UNErrorDomain` 1) (#52).
 */
export const developmentApp = (options: {
  /** The Electron executable as the electron package gives it. */
  readonly electron: string;
  readonly checkout: string;
  readonly iconSvgPath: string;
  /** The folder to keep the app in, which holds nothing else. */
  readonly cache: string;
}): string => {
  const { cache, checkout, electron, iconSvgPath } = options;
  if (process.platform !== "darwin") {
    return electron;
  }
  const source = realpathSync(candidateAppBundleOf(electron));
  const sourcePlist = join(source, "Contents", "Info.plist");
  if (!source.endsWith(".app") || !existsSync(sourcePlist)) {
    return electron;
  }
  const identity = developmentAppIdentity(checkout);
  const iconSvg = readFileSync(iconSvgPath, "utf8");
  const madeFrom = shortHash(
    JSON.stringify({
      recipe: copyRecipeVersion,
      source,
      executable: [statSync(electron).mtimeMs, statSync(electron).size],
      plist: statSync(sourcePlist).mtimeMs,
      icon: shortHash(iconSvg),
      ...identity,
    }),
  );
  const kept = join(cache, madeFrom);
  const executable = join(kept, appFolder, "Contents", "MacOS", basename(electron));
  if (!existsSync(executable)) {
    makeCopy({ source, identity, iconSvg, building: `${kept}.building-${process.pid}`, kept });
    if (!existsSync(executable)) {
      throw new Error(`The Development Copy's app in ${kept} is damaged: delete that folder.`);
    }
  }
  removeOlderCopies(cache, madeFrom);
  return executable;
};

const makeCopy = (options: {
  readonly source: string;
  readonly identity: { readonly name: string; readonly bundleId: string };
  readonly iconSvg: string;
  readonly building: string;
  readonly kept: string;
}): void => {
  const { building, iconSvg, identity, kept, source } = options;
  rmSync(building, { recursive: true, force: true });
  try {
    const bundle = join(building, appFolder);
    mkdirSync(building, { recursive: true });
    cpSync(source, bundle, {
      recursive: true,
      // Electron's frameworks hold relative links (#52).
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    const plist = join(bundle, "Contents", "Info.plist");
    for (const [key, value] of [
      ["CFBundleIdentifier", identity.bundleId],
      ["CFBundleName", identity.name],
      ["CFBundleDisplayName", identity.name],
      ["CFBundleIconFile", iconFile],
    ] as const) {
      setPlistString(plist, key, value);
    }
    writeAppIcon(iconSvg, join(bundle, "Contents", "Resources", iconFile));
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], {
      stdio: "pipe",
      timeout: toolLimits.codesign,
      killSignal: "SIGKILL",
    });
    renameSync(building, kept);
  } catch (error) {
    rmSync(building, { recursive: true, force: true });
    if (!existsSync(kept)) {
      throw error;
    }
  }
};

const removeOlderCopies = (cache: string, madeFrom: string): void => {
  for (const entry of readdirSync(cache)) {
    const building = buildingFolderNamePattern.exec(entry);
    if (entry === madeFrom || (building && isRunning(Number(building[1])))) {
      continue;
    }
    rmSync(join(cache, entry), { recursive: true, force: true });
  }
};

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isPermissionError(error);
  }
};

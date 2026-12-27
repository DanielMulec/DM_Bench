/**
 * The app a Development Copy runs in on macOS: a copy of the electron package's Electron.app
 * with a name and a bundle id of its own, signed again.
 *
 * macOS lets an app show notifications only once it has asked for them under a bundle id
 * that its code signature names and binds. The Electron.app that the electron package
 * downloads is signed by its linker alone: the signature names the identifier `Electron`
 * and binds no Info.plist, so macOS refuses every notification at once
 * (`UNErrorDomain` error 1) without ever asking. The copy, signed ad hoc over the whole
 * bundle, asks once under the Development Copy's own bundle id and then notifies.
 *
 * Each checkout gets a bundle id of its own. On a click macOS hands the notification to the
 * process that showed it, but brings to the front the one app that Launch Services knows by
 * that bundle id: with one bundle id for every checkout, a click on one Development Copy's
 * notification brought another checkout's copy to the front, or started it when it was not
 * running. A hidden Development Copy shows no notification, so macOS asks about a checkout
 * only once a visible copy of it notifies.
 *
 * The copy is kept in a folder named after what it was made from, and made again when that
 * changed. It is made in a folder of its own and moved in place whole, so that two starts at
 * once never use a copy that is half made. Its files are clones, so it takes no room of its
 * own on APFS.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const shortHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

/** The name and the bundle id of a checkout's Development Copy. */
export const developmentAppIdentity = (
  checkout: string,
): { readonly name: string; readonly bundleId: string } => {
  const folder = basename(checkout);
  const readable = folder
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");
  // Two checkouts can have folders of the same name: the full path tells them apart.
  const checkoutHash = shortHash(checkout).slice(0, 8);
  return {
    name: `DM Bench Development Copy (${folder})`,
    bundleId: `dev.dm-bench.development-copy.${readable || "checkout"}-${checkoutHash}`,
  };
};

// Raised whenever the way the copy is made changes, so that every older copy is made again.
const recipe = 2;

// The app's folder on disk. Short, as a folder name has to be: the checkout's name is only
// in the name macOS shows.
const appFolder = "DM Bench Development Copy.app";

// The folder a start makes a copy in before it moves it in place.
const buildingFolder = /\.building-(\d+)$/u;

const toolLimits = { plutil: 10_000, codesign: 120_000 } as const;

/**
 * Returns the executable to start a checkout's Development Copy with: on macOS the one in
 * the Development Copy's own app, made first when needed; elsewhere, or when Electron is no
 * app bundle, Electron's own.
 */
export const developmentApp = (options: {
  /** The Electron executable as the electron package gives it. */
  readonly electron: string;
  /** The checkout the Development Copy is started from. */
  readonly checkout: string;
  /** The folder to keep the app in, which holds nothing else. */
  readonly cache: string;
}): string => {
  const { cache, checkout, electron } = options;
  if (process.platform !== "darwin") {
    return electron;
  }
  // `<source>.app/Contents/MacOS/<executable>`, with the links on the way followed, so that
  // the copy is never a link through which its changes would reach Electron's own app.
  const source = realpathSync(dirname(dirname(dirname(electron))));
  const sourcePlist = join(source, "Contents", "Info.plist");
  // The electron package can be pointed at an Electron of one's own, which may be no app.
  if (!source.endsWith(".app") || !existsSync(sourcePlist)) {
    return electron;
  }
  const identity = developmentAppIdentity(checkout);
  const madeFrom = shortHash(
    JSON.stringify({
      recipe,
      source,
      executable: [statSync(electron).mtimeMs, statSync(electron).size],
      plist: statSync(sourcePlist).mtimeMs,
      ...identity,
    }),
  );
  const kept = join(cache, madeFrom);
  const executable = join(kept, appFolder, "Contents", "MacOS", basename(electron));
  if (!existsSync(executable)) {
    makeCopy({ source, identity, building: `${kept}.building-${process.pid}`, kept });
    if (!existsSync(executable)) {
      // A copy is only ever moved in whole: one without its executable was damaged since.
      throw new Error(`The Development Copy's app in ${kept} is damaged: delete that folder.`);
    }
  }
  removeOlderCopies(cache, madeFrom);
  return executable;
};

const makeCopy = (options: {
  readonly source: string;
  readonly identity: { readonly name: string; readonly bundleId: string };
  readonly building: string;
  readonly kept: string;
}): void => {
  const { building, identity, kept, source } = options;
  // What a process of the same id left behind.
  rmSync(building, { recursive: true, force: true });
  try {
    const bundle = join(building, appFolder);
    mkdirSync(building, { recursive: true });
    cpSync(source, bundle, {
      recursive: true,
      // Electron's frameworks hold relative links, which have to stay as they are.
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    const plist = join(bundle, "Contents", "Info.plist");
    for (const [key, value] of [
      ["CFBundleIdentifier", identity.bundleId],
      ["CFBundleName", identity.name],
      ["CFBundleDisplayName", identity.name],
    ] as const) {
      // Sets the key, also one the Info.plist does not have yet.
      execFileSync("plutil", ["-replace", key, "-string", value, plist], {
        stdio: "pipe",
        timeout: toolLimits.plutil,
        killSignal: "SIGKILL",
      });
    }
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], {
      stdio: "pipe",
      timeout: toolLimits.codesign,
      killSignal: "SIGKILL",
    });
    renameSync(building, kept);
  } catch (error) {
    rmSync(building, { recursive: true, force: true });
    // Another start moved the same copy in first, and that one is used: a folder in the way
    // is never replaced, as a Development Copy may run in it.
    if (!existsSync(kept)) {
      throw error;
    }
  }
};

// Removes the copies made from what Electron was before, and what starts that ended left
// behind. An older copy goes even while a Development Copy still runs in it, which happens
// only once Electron changed: kept, it would leave Launch Services two apps for one bundle id.
const removeOlderCopies = (cache: string, madeFrom: string): void => {
  for (const entry of readdirSync(cache)) {
    const building = buildingFolder.exec(entry);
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
    // The process runs, and belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

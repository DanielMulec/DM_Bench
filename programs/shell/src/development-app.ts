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

/**
 * The name and the bundle id of a checkout's Development Copy, a bundle id of its own for each
 * checkout: on a click macOS brings to the front the one app that Launch Services knows by the
 * notification's bundle id, which with one bundle id for every checkout was another
 * checkout's copy (#52).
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

const copyRecipeVersion = 2;

const appFolder = "DM Bench Development Copy.app";

const buildingFolderOfPid = /\.building-(\d+)$/u;

const toolLimits = { plutil: 10_000, codesign: 120_000 } as const;

const appBundleOfExecutable = (executable: string): string => dirname(dirname(dirname(executable)));

const setPlistString = (plist: string, key: string, value: string): void => {
  execFileSync("plutil", ["-replace", key, "-string", value, plist], {
    stdio: "pipe",
    timeout: toolLimits.plutil,
    killSignal: "SIGKILL",
  });
};

const runsAsSomeoneElse = (killError: unknown): boolean =>
  killError instanceof Error && "code" in killError && killError.code === "EPERM";

/**
 * Returns the executable to start a checkout's Development Copy with: on macOS the one in
 * the Development Copy's own app, made first when needed; elsewhere, or when Electron is no
 * app bundle, Electron's own. The own app is a copy of Electron.app with a name and a bundle
 * id of its own, signed ad hoc over the whole bundle: macOS lets an app notify only under a
 * bundle id that its code signature names and binds, and the electron package's Electron.app
 * is signed by its linker alone, so macOS refuses its every notification (`UNErrorDomain`
 * error 1) without asking (#52).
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
  // A copy of a link would change Electron's own app with it (#52).
  const source = realpathSync(appBundleOfExecutable(electron));
  const sourcePlist = join(source, "Contents", "Info.plist");
  if (!source.endsWith(".app") || !existsSync(sourcePlist)) {
    return electron;
  }
  const identity = developmentAppIdentity(checkout);
  const madeFrom = shortHash(
    JSON.stringify({
      recipe: copyRecipeVersion,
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
    ] as const) {
      setPlistString(plist, key, value);
    }
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], {
      stdio: "pipe",
      timeout: toolLimits.codesign,
      killSignal: "SIGKILL",
    });
    renameSync(building, kept);
  } catch (error) {
    rmSync(building, { recursive: true, force: true });
    const anotherStartMovedItInFirst = existsSync(kept);
    if (!anotherStartMovedItInFirst) {
      throw error;
    }
  }
};

// An older copy goes even while it runs, or Launch Services knows two apps by its id (#52).
const removeOlderCopies = (cache: string, madeFrom: string): void => {
  for (const entry of readdirSync(cache)) {
    const building = buildingFolderOfPid.exec(entry);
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
    return runsAsSomeoneElse(error);
  }
};

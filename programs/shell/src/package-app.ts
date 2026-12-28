import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  lstatSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { arch, platform, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";
import { Arch, build, Platform } from "electron-builder";

import { iconSources, writeAppIcon } from "./app-icon.ts";
import { installedApp } from "./installed-app.ts";
import { builtAppFiles } from "./parts.ts";
import { isVersionStamp } from "./version-stamp.ts";

const refuse = (message: string): never => {
  stderr.write(`${message}\n`);
  process.exit(2);
};

const { values } = parseArgs({
  options: { app: { type: "string" }, version: { type: "string" }, output: { type: "string" } },
  strict: true,
});
const builtApp = values.app ?? refuse("Name the built app's folder with --app.");
const version = values.version ?? refuse("Name the version stamp with --version.");
const output = values.output ?? refuse("Name the output folder with --output.");
if (!isVersionStamp(version)) {
  refuse(`${version} is no version stamp of the form <version>-local.<milliseconds>.<commit>.`);
}
if (!isAbsolute(builtApp) || !existsSync(join(builtApp, "package.json"))) {
  refuse(`${builtApp} is no built app named by an absolute path.`);
}
const fromApp = relative(builtApp, output);
const fromOutput = relative(output, builtApp);
const isInside = (fromFolder: string) =>
  fromFolder === "" || (!isAbsolute(fromFolder) && fromFolder.split(sep)[0] !== "..");
if (
  !isAbsolute(output) ||
  lstatSync(output, { throwIfNoEntry: false }) !== undefined ||
  isInside(fromApp) ||
  isInside(fromOutput)
) {
  refuse(
    `${output} is no absolute path to a folder that is not there yet, apart from ${builtApp}.`,
  );
}
if (platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) {
  refuse(`The Installed Copy is built on a Mac only, not on ${platform} ${arch}.`);
}

const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") {
  throw new TypeError("The electron package gave no path to the Electron binary.");
}
const electronDist = dirname(dirname(dirname(dirname(electron))));
const electronPackage: unknown = JSON.parse(
  readFileSync(join(electronDist, "../package.json"), "utf8"),
);
const electronVersion =
  typeof electronPackage === "object" &&
  electronPackage !== null &&
  "version" in electronPackage &&
  typeof electronPackage.version === "string"
    ? electronPackage.version
    : refuse("The electron package names no version.");

const stage = join(output, "stage");
const builderOutput = join(output, "electron-builder");
const app = join(output, installedApp.folder);
const icon = join(output, "icon.icns");

mkdirSync(output, { recursive: true });
cpSync(builtApp, stage, { recursive: true });
const manifest: unknown = JSON.parse(readFileSync(join(builtApp, "package.json"), "utf8"));
if (typeof manifest !== "object" || manifest === null) {
  throw new TypeError(`The built app's manifest in ${builtApp} is no object.`);
}
writeFileSync(
  join(stage, "package.json"),
  `${JSON.stringify({ ...manifest, productName: installedApp.name, version }, null, 2)}\n`,
);

writeAppIcon(readFileSync(iconSources.installed, "utf8"), icon);
const iconBytes = readFileSync(icon);
try {
  await build({
    projectDir: stage,
    targets: Platform.MAC.createTarget("dir", arch === "arm64" ? Arch.arm64 : Arch.x64),
    publish: "never",
    config: {
      appId: installedApp.bundleId,
      productName: installedApp.name,
      electronVersion,
      electronDist,
      asar: false,
      npmRebuild: false,
      nodeGypRebuild: false,
      buildDependenciesFromSource: false,
      directories: { output: builderOutput },
      files: ["**/*"],
      mac: {
        icon,
        identity: "-",
        hardenedRuntime: false,
        gatekeeperAssess: false,
        notarize: false,
        bundleVersion: version,
        bundleShortVersion: version,
      },
    },
  });
} finally {
  rmSync(icon, { force: true });
}

const packaged = readdirSync(builderOutput, { withFileTypes: true, recursive: true }).filter(
  (entry) => entry.isDirectory() && entry.name === installedApp.folder,
);
const [packagedBundle] = packaged;
if (packaged.length !== 1 || packagedBundle === undefined) {
  throw new Error(`electron-builder made ${packaged.length} apps in ${builderOutput}, not one.`);
}
renameSync(join(packagedBundle.parentPath, packagedBundle.name), app);
rmSync(builderOutput, { recursive: true, force: true });
rmSync(stage, { recursive: true, force: true });

const plist = join(app, "Contents/Info.plist");
const plistValue = (key: string): string =>
  execFileSync("plutil", ["-extract", key, "raw", "-o", "-", plist], {
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
  }).trim();
const expected = {
  CFBundleName: installedApp.name,
  CFBundleIdentifier: installedApp.bundleId,
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
};
const wrong = Object.entries(expected).filter(([key, value]) => plistValue(key) !== value);
if (wrong.length > 0) {
  throw new Error(
    `The packaged app's Info.plist holds ${wrong.map(([key]) => `${key} ${plistValue(key)}`).join(", ")}.`,
  );
}
const packagedIcon = join(app, "Contents/Resources", plistValue("CFBundleIconFile"));
if (!existsSync(packagedIcon) || !readFileSync(packagedIcon).equals(iconBytes)) {
  throw new Error(
    `The packaged app's icon ${packagedIcon} is not the one drawn from ${iconSources.installed}.`,
  );
}
execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
  stdio: "pipe",
  timeout: 120_000,
  killSignal: "SIGKILL",
});
const shown = spawnSync("codesign", ["--display", "--verbose=2", app], {
  encoding: "utf8",
  timeout: 10_000,
  killSignal: "SIGKILL",
});
if (shown.error !== undefined || shown.status !== 0) {
  throw new Error(
    `codesign --display ended with ${shown.status ?? shown.signal}: ${shown.error?.message ?? shown.stderr}`,
  );
}
const signature = shown.stderr;
for (const line of ["Signature=adhoc", `Identifier=${installedApp.bundleId}`]) {
  if (!signature.split("\n").includes(line)) {
    throw new Error(`The packaged app's signature lacks ${line}:\n${signature}`);
  }
}
const nodeModulesFolders = readdirSync(app, { withFileTypes: true, recursive: true }).filter(
  (entry) => entry.isDirectory() && entry.name === "node_modules",
);
if (nodeModulesFolders.length > 0) {
  throw new Error(
    `The packaged app holds node_modules in ${nodeModulesFolders.map((entry) => relative(app, join(entry.parentPath, entry.name))).join(", ")}.`,
  );
}
const appResources = join(app, "Contents/Resources/app");
const missing = Object.values(builtAppFiles).filter(
  (file) => !existsSync(join(appResources, file)),
);
if (missing.length > 0) {
  throw new Error(`The packaged app lacks ${missing.join(", ")}.`);
}
stdout.write(
  `DM Bench ${version} packaged into ${app}: its Info.plist holds its name, bundle id and ` +
    "version, it carries DM Bench's icon, its ad-hoc signature binds the bundle id and verifies, and it holds no node_modules.\n",
);

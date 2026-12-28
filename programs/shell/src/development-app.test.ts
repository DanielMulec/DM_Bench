import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { iconSources, writeAppIcon } from "./app-icon.ts";
import { developmentApp, developmentAppIdentity } from "./development-app.ts";

describe("the Development Copy's identity", () => {
  it("names the checkout's folder and stays the same for the same checkout", () => {
    const identity = developmentAppIdentity("/Users/someone/Projekte/DM_Bench-wt-qa-shell");
    expect(identity.name).toBe("DM Bench Development Copy (DM_Bench-wt-qa-shell)");
    expect(identity.bundleId).toMatch(
      /^dev\.dm-bench\.development-copy\.dm-bench-wt-qa-shell-[0-9a-f]{8}$/u,
    );
    expect(developmentAppIdentity("/Users/someone/Projekte/DM_Bench-wt-qa-shell")).toEqual(
      identity,
    );
  });

  // macOS brings to the front the app it knows by the bundle id of a clicked notification.
  it("differs for two checkouts, also of the same folder name", () => {
    expect(developmentAppIdentity("/a/DM_Bench").bundleId).not.toBe(
      developmentAppIdentity("/b/DM_Bench").bundleId,
    );
    expect(developmentAppIdentity("/a/DM_Bench").bundleId).not.toBe(
      developmentAppIdentity("/a/DM_Bench-wt-other").bundleId,
    );
  });
});

const toolLimit = { timeout: 30_000, killSignal: "SIGKILL" } as const;

const plistValue = (plist: string, key: string): string =>
  execFileSync("plutil", ["-extract", key, "raw", "-o", "-", plist], {
    encoding: "utf8",
    ...toolLimit,
  }).trim();

const signature = (bundle: string): string => {
  const shown = spawnSync("codesign", ["-dv", bundle], { encoding: "utf8", ...toolLimit });
  return shown.stderr;
};

// `<bundle>/Contents/MacOS/<executable>`
const bundleOf = (executable: string) => join(executable, "..", "..", "..");

describe.runIf(process.platform === "darwin")("the Development Copy's app on macOS", () => {
  let folder = "";
  let source = "";
  let electron = "";
  let cache = "";
  let iconSvgPath = "";
  const checkout = "/Users/someone/Projekte/DM_Bench-wt-test";

  // A stand-in for Electron.app as the electron package downloads it, with an executable
  // someone else signed and a symbolic link inside, as its frameworks have.
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dm-bench-development-app-test-"));
    source = join(folder, "Electron.app");
    electron = join(source, "Contents", "MacOS", "Electron");
    cache = join(folder, "cache");
    iconSvgPath = join(folder, "development.svg");
    copyFileSync(iconSources.development, iconSvgPath);
    mkdirSync(join(source, "Contents", "MacOS"), { recursive: true });
    mkdirSync(join(source, "Contents", "Resources", "A"), { recursive: true });
    writeFileSync(join(source, "Contents", "Resources", "A", "file.txt"), "a resource\n");
    symlinkSync("A", join(source, "Contents", "Resources", "Current"));
    copyFileSync("/usr/bin/true", electron);
    chmodSync(electron, 0o755);
    const plist = join(source, "Contents", "Info.plist");
    execFileSync("plutil", ["-create", "xml1", plist], toolLimit);
    for (const [key, value] of [
      ["CFBundleIdentifier", "com.github.Electron"],
      ["CFBundleExecutable", "Electron"],
      ["CFBundleName", "Electron"],
      ["CFBundlePackageType", "APPL"],
    ] as const) {
      execFileSync("plutil", ["-insert", key, "-string", value, plist], toolLimit);
    }
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const start = () => developmentApp({ electron, checkout, iconSvgPath, cache });

  it("is a signed copy with the Development Copy's own bundle id, which is what macOS asks to notify for", () => {
    const executable = start();
    const bundle = bundleOf(executable);
    const identity = developmentAppIdentity(checkout);

    expect(executable.startsWith(cache)).toBe(true);
    const plist = join(bundle, "Contents", "Info.plist");
    expect(plistValue(plist, "CFBundleIdentifier")).toBe(identity.bundleId);
    expect(plistValue(plist, "CFBundleName")).toBe(identity.name);
    expect(plistValue(plist, "CFBundleDisplayName")).toBe(identity.name);
    expect(signature(bundle)).toContain(`Identifier=${identity.bundleId}`);
    expect(signature(bundle)).not.toContain("Info.plist=not bound");
    const verified = spawnSync("codesign", ["--verify", "--deep", "--strict", bundle], toolLimit);
    expect(verified.status).toBe(0);
    expect(readlinkSync(join(bundle, "Contents", "Resources", "Current"))).toBe("A");
    expect(plistValue(join(source, "Contents", "Info.plist"), "CFBundleIdentifier")).toBe(
      "com.github.Electron",
    );
  });

  const expectIconDrawnFromTheSvg = (bundle: string): void => {
    const drawn = join(folder, "drawn.icns");
    writeAppIcon(readFileSync(iconSvgPath, "utf8"), drawn);
    const iconFile = plistValue(join(bundle, "Contents", "Info.plist"), "CFBundleIconFile");
    expect(readFileSync(join(bundle, "Contents", "Resources", iconFile))).toEqual(
      readFileSync(drawn),
    );
  };

  it("carries the icon drawn from the Development Copy's SVG, under its signature", () => {
    const bundle = bundleOf(start());

    expectIconDrawnFromTheSvg(bundle);
    const verified = spawnSync("codesign", ["--verify", "--deep", "--strict", bundle], toolLimit);
    expect(verified.status).toBe(0);
  });

  it("is made again with the new icon when the icon's SVG changed, and the older copy goes", () => {
    const older = start();
    const svg = readFileSync(iconSvgPath, "utf8");
    writeFileSync(iconSvgPath, svg.replace(/(<rect [^>]*fill=")[^"]+/u, "$1#000000"));

    const bundle = bundleOf(start());

    expect(bundle).not.toBe(bundleOf(older));
    expect(existsSync(bundleOf(older))).toBe(false);
    expectIconDrawnFromTheSvg(bundle);
  });

  it("is made once and kept while Electron stays the same", () => {
    const executable = start();
    const sentinel = join(bundleOf(executable), "sentinel");
    writeFileSync(sentinel, "");

    expect(start()).toBe(executable);
    expect(existsSync(sentinel)).toBe(true);
  });

  it("is made again when Electron changed, and the older copy goes", () => {
    const older = start();
    const later = statSync(electron).mtimeMs / 1000 + 60;
    utimesSync(electron, later, later);

    const executable = start();

    expect(executable).not.toBe(older);
    expect(existsSync(executable)).toBe(true);
    expect(existsSync(bundleOf(older))).toBe(false);
  });

  it("leaves what a start still makes, and removes what an ended start left", () => {
    const running = join(cache, `0123456789ab.building-${process.pid}`);
    // No process has an id that high.
    const ended = join(cache, "0123456789ab.building-99999999");
    mkdirSync(running, { recursive: true });
    mkdirSync(ended, { recursive: true });

    start();

    expect(existsSync(running)).toBe(true);
    expect(existsSync(ended)).toBe(false);
  });

  it("is made whole once when several starts make it at the same time", async () => {
    const module = join(import.meta.dirname, "development-app.ts");
    const script = `import { developmentApp } from ${JSON.stringify(module)};
      process.stdout.write(developmentApp(${JSON.stringify({ electron, checkout, iconSvgPath, cache })}));`;
    const starts = Array.from(
      { length: 4 },
      () =>
        new Promise<{ code: number | null; output: string }>((settle) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", script]);
          let output = "";
          child.stdout.on("data", (chunk: Buffer) => {
            output += chunk.toString();
          });
          child.stderr.on("data", (chunk: Buffer) => {
            output += chunk.toString();
          });
          child.once("error", (error) => settle({ code: null, output: String(error) }));
          // Once its output has ended too.
          child.once("close", (code) => settle({ code, output }));
        }),
    );
    const results = await Promise.all(starts);

    expect(results.map(({ code }) => code)).toEqual([0, 0, 0, 0]);
    const executables = new Set(results.map(({ output }) => output));
    expect(executables.size).toBe(1);
    const [executable = ""] = executables;
    const verified = spawnSync(
      "codesign",
      ["--verify", "--deep", "--strict", bundleOf(executable)],
      toolLimit,
    );
    expect(verified.status).toBe(0);
    expect(readdirSync(cache)).toHaveLength(1);
  });

  it("is reported when it was damaged since", () => {
    const executable = start();
    rmSync(executable);

    expect(start).toThrow(/damaged/u);
  });

  it("is a copy of its own also when Electron's app is reached through a link", () => {
    const linked = join(folder, "linked", "Electron.app");
    mkdirSync(join(folder, "linked"));
    symlinkSync(source, linked);

    const executable = developmentApp({
      electron: join(linked, "Contents", "MacOS", "Electron"),
      checkout,
      iconSvgPath,
      cache,
    });

    expect(lstatSync(bundleOf(executable)).isDirectory()).toBe(true);
    expect(plistValue(join(source, "Contents", "Info.plist"), "CFBundleIdentifier")).toBe(
      "com.github.Electron",
    );
  });

  it("is not made for an Electron that is no app bundle", () => {
    const flat = join(folder, "flat", "electron");
    mkdirSync(join(folder, "flat"));
    copyFileSync("/usr/bin/true", flat);

    expect(developmentApp({ electron: flat, checkout, iconSvgPath, cache })).toBe(flat);
    expect(existsSync(cache)).toBe(false);
  });
});

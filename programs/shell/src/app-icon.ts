import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const iconFolder = join(import.meta.dirname, "../icon");

export const iconSources = {
  installed: join(iconFolder, "installed.svg"),
  development: join(iconFolder, "development.svg"),
} as const;

/** The images of an `.iconset`, by name and pixel size, as `iconutil(1)` reads them. */
export const iconsetImages: ReadonlyArray<readonly [name: string, pixels: number]> = [
  16, 32, 128, 256, 512,
].flatMap(
  (points) =>
    [
      [`icon_${points}x${points}.png`, points],
      [`icon_${points}x${points}@2x.png`, points * 2],
    ] as const,
);

const toolLimitMillis = 30_000;

const run = (tool: string, args: ReadonlyArray<string>): void => {
  execFileSync(tool, args, { stdio: "pipe", timeout: toolLimitMillis, killSignal: "SIGKILL" });
};

/**
 * Writes the macOS icon file `icns` from the SVG source `svg`, each size drawn from the vector
 * itself. Its scratch folder is made beside `icns`.
 */
export const writeAppIcon = (svg: string, icns: string): void => {
  const scratch = mkdtempSync(join(dirname(icns), ".app-icon-"));
  try {
    const source = join(scratch, "icon.svg");
    writeFileSync(source, svg);
    const iconset = join(scratch, "icon.iconset");
    mkdirSync(iconset);
    for (const [name, pixels] of iconsetImages) {
      const size = String(pixels);
      run("sips", ["-s", "format", "png", "-z", size, size, source, "--out", join(iconset, name)]);
    }
    run("iconutil", ["--convert", "icns", "--output", icns, iconset]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

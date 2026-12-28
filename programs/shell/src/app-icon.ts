import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const iconFolder = join(import.meta.dirname, "../icon");

/** The vector source of each copy's icon: one mark, on its own ground for each copy. */
export const iconSources = {
  installed: join(iconFolder, "installed.svg"),
  development: join(iconFolder, "development.svg"),
} as const;

/** The images an `.iconset` holds, by file name and pixel size, as `iconutil` asks for them. */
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
 * Writes the macOS icon file `icns` from the SVG `svg`, each size drawn from the vector itself.
 * macOS only: `sips` draws the SVG, `iconutil` packs the sizes.
 */
export const writeAppIcon = (svg: string, icns: string): void => {
  const scratch = mkdtempSync(join(tmpdir(), "dm-bench-app-icon-"));
  try {
    const iconset = join(scratch, "icon.iconset");
    mkdirSync(iconset);
    for (const [name, pixels] of iconsetImages) {
      const size = String(pixels);
      run("sips", ["-s", "format", "png", "-z", size, size, svg, "--out", join(iconset, name)]);
    }
    run("iconutil", ["--convert", "icns", "--output", icns, iconset]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

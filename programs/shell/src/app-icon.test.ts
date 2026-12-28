import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { iconSources, iconsetImages, writeAppIcon } from "./app-icon.ts";

const markOf = (svg: string): string => {
  const marks = [...readFileSync(svg, "utf8").matchAll(/<path [^>]*\bd="([^"]+)"/gu)];
  expect(marks).toHaveLength(1);
  return marks[0]?.[1] ?? "";
};

const groundOf = (svg: string): string | undefined =>
  /<rect [^>]*fill="([^"]+)"/u.exec(readFileSync(svg, "utf8"))?.[1];

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG's width and height, from its first chunk, which the PNG specification makes IHDR. */
const sizeOf = (png: string): readonly [width: number, height: number] => {
  const bytes = readFileSync(png);
  expect(bytes.subarray(0, 8)).toEqual(pngSignature);
  expect(bytes.toString("latin1", 12, 16)).toBe("IHDR");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

const svgOf = (path: string): string => readFileSync(path, "utf8");

describe("the icons' sources", () => {
  it("draw the same mark for both copies, on another ground", () => {
    expect(markOf(iconSources.development)).toBe(markOf(iconSources.installed));
    expect(groundOf(iconSources.development)).not.toBe(groundOf(iconSources.installed));
  });
});

describe.runIf(process.platform === "darwin")("the app icon on macOS", () => {
  let folder = "";

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dm-bench-app-icon-test-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it.each(Object.entries(iconSources))(
    "holds each size macOS asks for, from 16 to 1,024 pixels, for the %s copy",
    (_copy, svg) => {
      const icns = join(folder, "icon.icns");
      writeAppIcon(svgOf(svg), icns);

      const iconset = join(folder, "back.iconset");
      execFileSync("iconutil", ["--convert", "iconset", "--output", iconset, icns], {
        timeout: 30_000,
        killSignal: "SIGKILL",
      });
      const images = readdirSync(iconset).toSorted();
      expect(images).toEqual(iconsetImages.map(([name]) => name).toSorted());
      for (const [name, pixels] of iconsetImages) {
        expect(sizeOf(join(iconset, name))).toEqual([pixels, pixels]);
      }
    },
  );

  it("leaves nothing beside the icon file but the icon file", () => {
    writeAppIcon(svgOf(iconSources.installed), join(folder, "icon.icns"));

    expect(readdirSync(folder)).toEqual(["icon.icns"]);
  });

  it("is the same file each time it is drawn from the same source", () => {
    writeAppIcon(svgOf(iconSources.installed), join(folder, "first.icns"));
    writeAppIcon(svgOf(iconSources.installed), join(folder, "second.icns"));

    expect(readFileSync(join(folder, "first.icns"))).toEqual(
      readFileSync(join(folder, "second.icns")),
    );
  });
});

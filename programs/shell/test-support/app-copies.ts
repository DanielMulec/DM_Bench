import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A stand-in for a copy of the app: its Info.plist with the bundle id, and a label as its executable. */
export const putCopy = (folder: string, label: string, bundleId = "dev.dm-bench.app"): void => {
  mkdirSync(join(folder, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(folder, "Contents/MacOS/DM Bench"), label);
  writeFileSync(
    join(folder, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n` +
      `\t<key>CFBundleExecutable</key>\n\t<string>DM Bench</string>\n` +
      `\t<key>CFBundleIdentifier</key>\n\t<string>${bundleId}</string>\n</dict>\n</plist>\n`,
  );
};

export const labelOf = (folder: string): string =>
  readFileSync(join(folder, "Contents/MacOS/DM Bench"), "utf8");

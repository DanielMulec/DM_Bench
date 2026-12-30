import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { exit, stdout } from "node:process";
import { parseArgs } from "node:util";
import { build } from "vite-plus";

import { iconSources } from "./app-icon.ts";
import { developmentApp } from "./development-app.ts";
import { refusedDataFolder } from "./development-data-folder.ts";

const shellFolder = join(import.meta.dirname, "..");
const windowFolder = join(shellFolder, "../window");
const checkout = join(shellFolder, "../..");

const { values } = parseArgs({
  options: {
    "data-folder": { type: "string", default: join(checkout, ".dmbench") },
    visible: { type: "boolean", default: false },
  },
  strict: true,
});
const dataFolder = values["data-folder"];
const refused = refusedDataFolder(dataFolder, homedir());
if (refused !== undefined) {
  throw new TypeError(refused);
}

for (const folder of [windowFolder, shellFolder]) {
  await build({ root: folder, configFile: join(folder, "vite.config.ts"), logLevel: "warn" });
}

const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") {
  throw new TypeError("The electron package gave no path to the Electron binary.");
}
const executable = developmentApp({
  electron,
  checkout,
  iconSvgPath: iconSources.development,
  cache: join(shellFolder, "node_modules/.cache/development-copy"),
});

const ownerOnly = 0o700;
mkdirSync(dataFolder, { recursive: true, mode: ownerOnly });
const args = [shellFolder, `--data-folder=${dataFolder}`, ...(values.visible ? ["--visible"] : [])];
// Electron ends at once on a second SIGINT (#41).
const shell = spawn(executable, args, { stdio: "inherit", detached: true });
shell.once("spawn", () => {
  stdout.write(
    `DM Bench Development Copy: Shell process ${shell.pid}, Data Folder ${dataFolder}, ` +
      `${values.visible ? "Window visible" : "Window hidden"}, debugging port in ` +
      `${join(dataFolder, "debugging-port")}\n`,
  );
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => shell.kill(signal));
}
shell.once("exit", (code) => exit(code ?? 1));

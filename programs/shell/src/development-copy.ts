/**
 * Starts a Development Copy from this checkout: `pnpm dev [--visible]`.
 *
 * It builds the Window's interface and the Shell's preload, and starts the Shell on the
 * checkout's own Data Folder, `.dmbench`. The Window stays hidden unless `--visible` is
 * given. The Shell writes its debugging port to `.dmbench/debugging-port`. This command
 * runs as long as the Shell does, hands it Ctrl+C and the signals to stop, and ends with it.
 * On macOS the Shell runs in the Development Copy's own app, so that it may notify.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { exit, stdout } from "node:process";
import { parseArgs } from "node:util";
import { build } from "vite-plus";

import { developmentApp } from "./development-app.ts";

const { values } = parseArgs({
  options: { visible: { type: "boolean", default: false } },
  strict: true,
});

const shellFolder = join(import.meta.dirname, "..");
const windowFolder = join(shellFolder, "../window");
const checkout = join(shellFolder, "../..");
const dataFolder = join(checkout, ".dmbench");

for (const folder of [windowFolder, shellFolder]) {
  await build({ root: folder, configFile: join(folder, "vite.config.ts"), logLevel: "warn" });
}

// The electron package gives the path of the Electron binary, downloading it the first time.
const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") {
  throw new TypeError("The electron package gave no path to the Electron binary.");
}
const executable = developmentApp({
  electron,
  checkout,
  // Beside the installed packages: made from one of them, and never part of the checkout.
  cache: join(shellFolder, "node_modules/.cache/development-copy"),
});

// Readable by its owner only, as the Host makes a Data Folder.
mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
const args = [shellFolder, `--data-folder=${dataFolder}`, ...(values.visible ? ["--visible"] : [])];
// A process group of its own, so that a Ctrl+C in the terminal reaches the Shell once,
// through this command: Electron ends at once on a second such signal.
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

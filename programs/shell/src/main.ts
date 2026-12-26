/**
 * The Shell: `electron programs/shell --data-folder=<folder> [--visible]`.
 *
 * It makes the Window's access, starts the Host on the Data Folder, opens the Window on the
 * interface build and offers the page its channel. The Window's browser storage is the
 * folder `window` inside the Data Folder. The Window starts hidden unless `--visible` is
 * given, and a debugging port opens on a free port, written to the file `debugging-port`
 * inside the Data Folder. Quitting stops the Host and waits for it to end; on macOS closing
 * the Window quits neither, and a click on the Dock icon brings the Window back.
 */
import { app, BrowserWindow, dialog, ipcMain, protocol, session } from "electron";
import type { IpcMainInvokeEvent, OpenDialogOptions } from "electron";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stderr } from "node:process";

import { channelMessages } from "./channel-names.ts";
import { startHostProcess } from "./host-process.ts";
import type { HostProcess } from "./host-process.ts";
import { serveInterface } from "./interface.ts";
import {
  contentSecurityPolicy,
  interfaceSchemeSettings,
  interfaceUrl,
  isInterface,
  refusePermissions,
  secureShell,
  windowPreferences,
} from "./safety.ts";

const shellFolder = app.getAppPath();
const paths = {
  hostProgram: join(shellFolder, "../host/src/main.ts"),
  interfaceBuild: join(shellFolder, "../window/dist"),
  preload: join(shellFolder, "dist/preload.cjs"),
};

const report = (line: string) => {
  stderr.write(`DM Bench Shell: ${line}\n`);
};

const dataFolder = app.commandLine.getSwitchValue("data-folder");
if (!isAbsolute(dataFolder)) {
  report("name the Data Folder with --data-folder=<absolute path>.");
  process.exit(2);
}
const visible = app.commandLine.hasSwitch("visible");
const debuggingPortFile = join(dataFolder, "debugging-port");
// Chromium writes the port it opened here, in the Window's browser storage.
const chromiumPortFile = join(dataFolder, "window", "DevToolsActivePort");

// Before anything else, so that Electron writes nothing outside the Data Folder.
app.setPath("userData", join(dataFolder, "window"));
// One Shell per Data Folder: a second one would start a second Host on the same records.
if (!app.requestSingleInstanceLock()) {
  report(`a Shell already runs on ${dataFolder}.`);
  process.exit(1);
}
secureShell();
protocol.registerSchemesAsPrivileged([interfaceSchemeSettings]);
rmSync(debuggingPortFile, { force: true });
rmSync(chromiumPortFile, { force: true });
app.commandLine.appendSwitch("remote-debugging-port", "0");
if (!visible) {
  app.dock?.hide();
}

let quitting = false;
// The running Host, from when it gave out its address until its process has ended.
let host: HostProcess | null = null;
let hostStopping = false;
app.on("before-quit", () => {
  quitting = true;
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => app.quit());
}
// The Host is stopped, and the Shell waits for it to end, before the Shell ends; a quit
// asked for again meanwhile waits too.
app.on("will-quit", (event) => {
  if (host !== null) {
    event.preventDefault();
    if (!hostStopping) {
      hostStopping = true;
      report("stopping the Host.");
      void host.stop().then(() => app.quit());
    }
    return;
  }
  rmSync(debuggingPortFile, { force: true });
});
// On macOS the Window is hidden instead, and the Shell runs on; elsewhere this quits.
app.on("window-all-closed", () => app.quit());

// Runs once Electron is ready. Not awaited at the top of this module: Electron is ready
// only after a main module's top-level awaits have ended, so that would wait forever.
const openWindow = async () => {
  writeFileSync(debuggingPortFile, `${readFileSync(chromiumPortFile, "utf8").split("\n")[0]}\n`);
  refusePermissions(session.defaultSession);

  // The Window's access lives in this process's memory, in the Host's and in the page's.
  const access = randomBytes(32).toString("base64url");
  const started = await startHostProcess({ program: paths.hostProgram, dataFolder, access });
  host = started;
  void started.ended.then((code) => {
    host = null;
    if (hostStopping) {
      report(`the Host ended with ${code}.`);
    } else {
      report(`the Host ended by itself with ${code}; the Shell ends too.`);
      app.quit();
    }
  });

  serveInterface(paths.interfaceBuild, contentSecurityPolicy(started.url));

  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    show: false,
    webPreferences: windowPreferences(paths.preload),
  });

  // The channel answers the Window's interface only, in its main frame.
  const fromInterface = (event: IpcMainInvokeEvent) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      !isInterface(event.senderFrame.url)
    ) {
      throw new Error("The Shell's channel answers the Window's interface only.");
    }
  };
  ipcMain.handle(channelMessages.hostAddress, (event) => {
    fromInterface(event);
    return { url: started.url, access };
  });
  ipcMain.handle(channelMessages.pickFolder, async (event) => {
    fromInterface(event);
    const options: OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
    const picked = visible
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });

  window.on("close", (event) => {
    if (process.platform === "darwin" && !quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  const bringBack = () => {
    if (visible) {
      window.show();
      window.focus();
    }
  };
  app.on("activate", bringBack);
  app.on("second-instance", bringBack);
  if (visible) {
    window.once("ready-to-show", () => window.show());
  }
  await window.loadURL(interfaceUrl);
};

// A Shell that cannot open its Window ends; a Host it started then ends with it.
app
  .whenReady()
  .then(openWindow)
  .catch((error: unknown) => {
    report(error instanceof Error ? error.message : String(error));
    rmSync(debuggingPortFile, { force: true });
    app.exit(1);
  });

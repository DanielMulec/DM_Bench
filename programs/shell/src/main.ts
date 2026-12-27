/**
 * The Shell: `electron programs/shell --data-folder=<folder> [--visible]`.
 *
 * It makes the Window's access, starts the Host on the Data Folder, opens the Window on the
 * interface build and offers the page its channel. The Window's browser storage is the
 * folder `window` inside the Data Folder. The Window starts hidden unless `--visible` is
 * given, and a debugging port opens on a free port, written to the file `debugging-port`
 * inside the Data Folder. Quitting stops the Host and waits for it to end; on macOS closing
 * the Window quits neither, and a click on the Dock icon brings the Window back. The Shell
 * tells the page whether the Window is visible and in front, and every change of that, and
 * shows the system notifications the page asks for.
 */
import { app, BrowserWindow, dialog, ipcMain, protocol, session } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stderr } from "node:process";

import { channelMessages } from "./channel-names.ts";
import { startHostProcess } from "./host-process.ts";
import type { HostProcess } from "./host-process.ts";
import { serveInterface } from "./interface.ts";
import { showNotifications } from "./notifications.ts";
import {
  assertFromInterface,
  contentSecurityPolicy,
  interfaceSchemeSettings,
  interfaceUrl,
  refuseRequests,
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
let failed = false;
// The Host, from its start until its process has ended.
let host: HostProcess | null = null;
let hostStopping = false;
app.on("before-quit", () => {
  quitting = true;
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => app.quit());
}
// A Shell that cannot go on says why and quits, with an exit code that says it failed.
const fail = (reason: string) => {
  if (!failed) {
    failed = true;
    report(reason);
  }
  app.quit();
};
// The Host is stopped, also while it is still starting, and the Shell waits for it to end
// before it ends itself; a quit asked for again meanwhile waits too.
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
  if (failed) {
    event.preventDefault();
    app.exit(1);
  }
});
// On macOS the Window is hidden instead, and the Shell runs on; elsewhere this quits.
app.on("window-all-closed", () => app.quit());

// Runs once Electron is ready. Not awaited at the top of this module: Electron is ready
// only after a main module's top-level awaits have ended, so that would wait forever.
const startShell = async () => {
  writeFileSync(debuggingPortFile, `${readFileSync(chromiumPortFile, "utf8").split("\n")[0]}\n`);
  refuseRequests(session.defaultSession);

  // The Window's access lives in this process's memory, in the Host's and in the page's.
  const access = randomBytes(32).toString("base64url");
  const started = startHostProcess({ program: paths.hostProgram, dataFolder, access });
  host = started;
  void started.ended.then((code) => {
    host = null;
    if (hostStopping) {
      report(`the Host ended with ${code}.`);
    } else {
      fail(`the Host ended by itself with ${code}; the Shell ends too.`);
    }
  });
  const hostUrl = await started.address;
  if (quitting) {
    return;
  }

  serveInterface(paths.interfaceBuild, contentSecurityPolicy(hostUrl));

  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    show: false,
    webPreferences: windowPreferences(paths.preload),
  });

  ipcMain.handle(channelMessages.hostAddress, (event) => {
    assertFromInterface(event, window);
    return { url: hostUrl, access };
  });
  ipcMain.handle(channelMessages.pickFolder, async (event) => {
    assertFromInterface(event, window);
    const options: OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
    const picked = visible
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });
  showNotifications({ window, visible, report });

  // Whether the Window is visible and in front: a hidden Window, as on macOS after it was
  // closed or in a hidden Development Copy, is not, and neither is one behind another app.
  // The page is told without asking: at each load, once its preload has run, and at every
  // change.
  const inFront = () => window.isVisible() && !window.isMinimized() && window.isFocused();
  let toldInFront: boolean | null = null;
  const tellInFront = (again: boolean) => {
    // A Window that closes as the Shell quits has no page left to tell.
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return;
    }
    const now = inFront();
    if (again || now !== toldInFront) {
      toldInFront = now;
      window.webContents.send(channelMessages.windowInFront, now);
    }
  };
  window.webContents.on("dom-ready", () => tellInFront(true));
  const changed = () => tellInFront(false);
  window.on("show", changed);
  window.on("hide", changed);
  window.on("focus", changed);
  window.on("blur", changed);
  window.on("minimize", changed);
  window.on("restore", changed);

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

app
  .whenReady()
  .then(startShell)
  .catch((error: unknown) => {
    fail(error instanceof Error ? error.message : String(error));
  });

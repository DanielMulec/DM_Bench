import { app, BrowserWindow, dialog, ipcMain, protocol, session } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stderr } from "node:process";

import { channelMessages } from "./channel-names.ts";
import { contentSecurityPolicy } from "./content-security-policy.ts";
import { chromiumDebuggingPort } from "./debugging-port.ts";
import { startHostProcess } from "./host-process.ts";
import type { HostProcess } from "./host-process.ts";
import { serveInterface } from "./interface.ts";
import { showNotifications } from "./notifications.ts";
import type { ShellParts } from "./parts.ts";
import {
  assertFromInterface,
  interfaceSchemeSettings,
  interfaceUrl,
  refuseRequests,
  secureShell,
  windowPreferences,
} from "./safety.ts";
import { commitOfStamp } from "./version-stamp.ts";

const report = (line: string) => {
  stderr.write(`DM Bench Shell: ${line}\n`);
};

/**
 * Starts the Shell on the Data Folder its command line names. It ends with 1 also when the Host
 * it stopped did not end with 0.
 */
export const runShell = (paths: ShellParts, version: string): void => {
  app.setAboutPanelOptions({ applicationVersion: version, version: commitOfStamp(version) ?? "" });
  const dataFolder = app.commandLine.getSwitchValue("data-folder");
  if (!isAbsolute(dataFolder)) {
    report("name the Data Folder with --data-folder=<absolute path>.");
    process.exit(2);
  }
  const visible = app.commandLine.hasSwitch("visible") && !app.commandLine.hasSwitch("hidden");
  const noModules = app.commandLine.hasSwitch("no-modules");
  const debuggingPortFile = join(dataFolder, "debugging-port");
  // Chromium writes the debugging port it opened into its browser storage (#41).
  const chromiumPortFile = join(dataFolder, "window", "DevToolsActivePort");

  // The single instance lock is per `userData` folder:
  // https://www.electronjs.org/docs/latest/api/app#apprequestsingleinstancelockadditionaldata
  app.setPath("userData", join(dataFolder, "window"));
  const theOnlyShellOnThisDataFolder = app.requestSingleInstanceLock();
  if (!theOnlyShellOnThisDataFolder) {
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
  let runningHost: HostProcess | null = null;
  let hostStopping = false;
  app.on("before-quit", () => {
    quitting = true;
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => app.quit());
  }
  const quitAsFailed = (reason: string) => {
    if (!failed) {
      failed = true;
      report(reason);
    }
    app.quit();
  };
  const stopTheHostOnceThenQuit = (host: HostProcess) => {
    if (!hostStopping) {
      hostStopping = true;
      report("stopping the Host.");
      void host.stop().then(() => app.quit());
    }
  };
  app.on("will-quit", (event) => {
    if (runningHost !== null) {
      event.preventDefault();
      stopTheHostOnceThenQuit(runningHost);
      return;
    }
    rmSync(debuggingPortFile, { force: true });
    if (failed) {
      event.preventDefault();
      app.exit(1);
    }
  });
  app.on("window-all-closed", () => app.quit());

  const startShell = async () => {
    writeFileSync(debuggingPortFile, `${await chromiumDebuggingPort(chromiumPortFile)}\n`);
    refuseRequests(session.defaultSession);

    const access = randomBytes(32).toString("base64url");
    const started = startHostProcess({
      program: paths.hostProgram,
      dataFolder,
      access,
      noModules,
    });
    runningHost = started;
    void started.ended.then((code) => {
      runningHost = null;
      if (hostStopping) {
        report(`the Host ended with ${code}.`);
        failed ||= code !== 0;
      } else {
        quitAsFailed(`the Host ended by itself with ${code}; the Shell ends too.`);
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

    const visibleAndInFront = () =>
      window.isVisible() && !window.isMinimized() && window.isFocused();
    const pageGone = () => window.isDestroyed() || window.webContents.isDestroyed();
    let toldInFront: boolean | null = null;
    const tellInFront = (again: boolean) => {
      if (pageGone()) {
        return;
      }
      const now = visibleAndInFront();
      if (again || now !== toldInFront) {
        toldInFront = now;
        window.webContents.send(channelMessages.windowInFront, now);
      }
    };
    // dom-ready comes at each load, once the preload has run (#55).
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

  // Electron is ready only after the main module's top-level awaits have ended (#41).
  app
    .whenReady()
    .then(startShell)
    .catch((error: unknown) => {
      quitAsFailed(error instanceof Error ? error.message : String(error));
    });
};

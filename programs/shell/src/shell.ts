import { app, BrowserWindow, dialog, ipcMain, protocol, session } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stderr } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { bringToFront } from "./bring-to-front.ts";
import { channelMessages } from "./channel-names.ts";
import { contentSecurityPolicy } from "./content-security-policy.ts";
import { chromiumDebuggingPort } from "./debugging-port.ts";
import { isHostEndedEarly, startHostProcess } from "./host-process.ts";
import type { HostProcess } from "./host-process.ts";
import { serveInterface } from "./interface.ts";
import { startLogFile } from "./log-file.ts";
import { showNotifications } from "./notifications.ts";
import type { ShellParts } from "./parts.ts";
import { cleanUpAtStart, swapAtQuit } from "./quit-swap.ts";
import {
  assertFromInterface,
  interfaceSchemeSettings,
  interfaceUrl,
  refuseRequests,
  secureShell,
  windowPreferences,
} from "./safety.ts";
import { decideStart } from "./start-decision.ts";
import type { StartSwitches } from "./start-decision.ts";
import { startFailureText, startFailureTitle } from "./start-failure.ts";
import type { StartFailure } from "./start-failure.ts";
import { commitOfStamp } from "./version-stamp.ts";

const startSwitches = (): StartSwitches => ({
  dataFolder: app.commandLine.hasSwitch("data-folder")
    ? app.commandLine.getSwitchValue("data-folder")
    : undefined,
  visible: app.commandLine.hasSwitch("visible"),
  hidden: app.commandLine.hasSwitch("hidden"),
  debuggingPort: app.commandLine.hasSwitch("remote-debugging-port")
    ? app.commandLine.getSwitchValue("remote-debugging-port")
    : undefined,
});

const cleanUpWaitMillis = 10_000;

const shellLine = (line: string) => `DM Bench Shell: ${line}\n`;
const reportToStderr = (line: string) => stderr.write(shellLine(line));

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const showStartFailure = (visible: boolean, failure: StartFailure): void => {
  if (visible) {
    dialog.showErrorBox(startFailureTitle, startFailureText(failure));
  }
};

/** It ends with 1 also when the Host it stopped did not end with 0. */
export const runShell = (paths: ShellParts, version: string): void => {
  app.setAboutPanelOptions({ applicationVersion: version, version: commitOfStamp(version) ?? "" });
  const decided = decideStart({
    packaged: app.isPackaged,
    home: homedir(),
    switches: startSwitches(),
  });
  if (decided._tag === "Refused") {
    reportToStderr(decided.reason);
    showStartFailure(decided.visible, {
      reason: decided.reason,
      lastWords: undefined,
      version,
      log: undefined,
    });
    process.exit(2);
  }
  const { dataFolder, debuggingPort, visible } = decided;
  const noModules = app.commandLine.hasSwitch("no-modules");
  const debuggingPortFile = join(dataFolder, "debugging-port");
  // Chromium writes the debugging port it opened into its browser storage (#41).
  const chromiumPortFile = join(dataFolder, "window", "DevToolsActivePort");

  try {
    mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
  } catch (error) {
    const reason = `The Data Folder ${dataFolder} could not be made: ${reasonOf(error)}`;
    reportToStderr(reason);
    showStartFailure(visible, { reason, lastWords: undefined, version, log: undefined });
    process.exit(1);
  }
  // The single instance lock is per `userData` folder:
  // https://www.electronjs.org/docs/latest/api/app#apprequestsingleinstancelockadditionaldata
  app.setPath("userData", join(dataFolder, "window"));
  const theOnlyShellOnThisDataFolder = app.requestSingleInstanceLock();
  if (!theOnlyShellOnThisDataFolder) {
    reportToStderr(`a Shell already runs on ${dataFolder}.`);
    process.exit(1);
  }
  const log = startLogFile(dataFolder, reportToStderr);
  const report = (line: string) => {
    const written = shellLine(line);
    stderr.write(written);
    log.write(written);
  };
  report(`DM Bench ${version} starts on ${dataFolder}, process ${process.pid}.`);
  for (const problem of log.startProblems) {
    report(problem);
  }
  let cleaningUp: Promise<void> | undefined = cleanUpAtStart({
    packaged: app.isPackaged,
    executable: process.execPath,
  })
    .then(
      (lines) => {
        for (const line of lines) {
          report(line);
        }
      },
      (error: unknown) => report(`the replaced copies could not be removed: ${reasonOf(error)}`),
    )
    .finally(() => {
      cleaningUp = undefined;
    });
  secureShell();
  protocol.registerSchemesAsPrivileged([interfaceSchemeSettings]);
  if (debuggingPort !== null) {
    try {
      rmSync(debuggingPortFile, { force: true });
      rmSync(chromiumPortFile, { force: true });
    } catch (error) {
      const reason = `The debugging port's files could not be removed: ${reasonOf(error)}`;
      report(reason);
      showStartFailure(visible, { reason, lastWords: undefined, version, log: log.file });
      process.exit(1);
    }
    app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  }
  if (!visible) {
    app.dock?.hide();
  }

  let quitting = false;
  let failed = false;
  let runningHost: HostProcess | null = null;
  let hostReady = false;
  let hostStopping = false;
  let shownWindow: BrowserWindow | null = null;
  let frontAsked = false;
  let swapTried = false;
  let cleanUpWaited = false;
  const bringBack = () => {
    if (!visible) {
      return;
    }
    if (shownWindow === null) {
      frontAsked = true;
      return;
    }
    bringToFront(shownWindow);
  };
  app.on("activate", bringBack);
  app.on("second-instance", bringBack);
  app.on("before-quit", () => {
    quitting = true;
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => app.quit());
  }
  const quitAsFailed = (reason: string, failure?: StartFailure) => {
    if (!failed) {
      failed = true;
      report(reason);
      if (failure !== undefined) {
        showStartFailure(visible, failure);
      }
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
  const quitOnceCleanedUp = (cleaning: Promise<void>) => {
    if (cleanUpWaited) {
      return;
    }
    cleanUpWaited = true;
    report("waiting for the removal of the replaced copies before the quit ends.");
    void Promise.race([cleaning, sleep(cleanUpWaitMillis, undefined, { ref: false })]).then(() => {
      cleaningUp = undefined;
      app.quit();
    });
  };
  app.on("will-quit", (event) => {
    if (runningHost !== null) {
      event.preventDefault();
      stopTheHostOnceThenQuit(runningHost);
      return;
    }
    if (cleaningUp !== undefined) {
      event.preventDefault();
      quitOnceCleanedUp(cleaningUp);
      return;
    }
    if (debuggingPort !== null) {
      rmSync(debuggingPortFile, { force: true });
    }
    if (!swapTried) {
      swapTried = true;
      const swapped = swapAtQuit({
        packaged: app.isPackaged,
        afterFailure: failed,
        executable: process.execPath,
      });
      if (swapped !== undefined) {
        report(swapped);
      }
    }
    if (failed) {
      event.preventDefault();
      app.exit(1);
    }
  });
  app.on("window-all-closed", () => app.quit());

  const startShell = async () => {
    if (debuggingPort !== null) {
      writeFileSync(debuggingPortFile, `${await chromiumDebuggingPort(chromiumPortFile)}\n`);
    }
    refuseRequests(session.defaultSession);

    const access = randomBytes(32).toString("base64url");
    const started = startHostProcess({
      program: paths.hostProgram,
      dataFolder,
      access,
      noModules,
      log: log.write,
    });
    runningHost = started;
    void started.ended.then((code) => {
      runningHost = null;
      if (hostStopping) {
        report(`the Host ended with ${code}.`);
        failed ||= code !== 0;
      } else if (hostReady) {
        quitAsFailed(`the Host ended by itself with ${code}; the Shell ends too.`);
      }
    });
    const hostUrl = await started.address;
    hostReady = true;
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
    if (visible) {
      window.once("ready-to-show", () => {
        shownWindow = window;
        if (frontAsked) {
          bringToFront(window);
        } else {
          window.show();
        }
      });
    }
    await window.loadURL(interfaceUrl);
  };

  // Electron is ready only after the main module's top-level awaits have ended (#41).
  app
    .whenReady()
    .then(startShell)
    .catch((error: unknown) => {
      const reason = reasonOf(error);
      if (quitting) {
        report(`the start ended with the quit: ${reason}`);
        return;
      }
      const lastWords = isHostEndedEarly(error) ? error.lastWords : undefined;
      quitAsFailed(reason, { reason, lastWords, version, log: log.file });
    });
};

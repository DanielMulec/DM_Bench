import { app, shell } from "electron";
import type {
  BrowserWindow,
  CustomScheme,
  IpcMainInvokeEvent,
  Session,
  WebContents,
  WebPreferences,
} from "electron";

/** The interface is served under its own scheme, never from `file:`. */
export const interfaceScheme = "dm-bench";
const interfaceHost = "window";
const interfacePath = "/index.html";

export const interfaceUrl = `${interfaceScheme}://${interfaceHost}${interfacePath}`;

const isInterface = (address: string): boolean => {
  if (!URL.canParse(address)) {
    return false;
  }
  const url = new URL(address);
  return (
    url.protocol === `${interfaceScheme}:` &&
    url.host === interfaceHost &&
    url.pathname === interfacePath &&
    url.username === "" &&
    url.password === ""
  );
};

/**
 * The interface's scheme: a standard, secure origin of its own, with no privilege beyond
 * that. It is registered before the Shell is ready.
 */
export const interfaceSchemeSettings: CustomScheme = {
  scheme: interfaceScheme,
  privileges: {
    standard: true,
    secure: true,
    bypassCSP: false,
    allowServiceWorkers: false,
    supportFetchAPI: false,
    corsEnabled: false,
    stream: false,
    codeCache: false,
  },
};

/** The settings of the Window's page, none left to Electron's default. */
export const windowPreferences = (preload: string): WebPreferences => ({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  preload,
  experimentalFeatures: false,
  enableWebSQL: false,
  plugins: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
});

/**
 * Settings that hold for the whole Shell, made before it is ready: every page sandboxed unless
 * `--no-sandbox` turns Chromium's sandbox off, and each new page's navigation and windows kept
 * to the interface.
 */
export const secureShell = (): void => {
  // Under `enableSandbox`, Electron 45.8.2's helper processes do not take `--no-sandbox` and end
  // where the sandbox cannot run, as on Linux as root (#80).
  if (!app.commandLine.hasSwitch("no-sandbox")) {
    app.enableSandbox();
  }
  app.on("web-contents-created", (_event, contents) => {
    keepToInterface(contents);
  });
};

/**
 * Every permission request and check of the page refused, devices and screen capture too,
 * and every download.
 */
export const refuseRequests = (session: Session): void => {
  session.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.setDisplayMediaRequestHandler((_request, callback) => {
    callback(null);
  });
  session.on("will-download", (event) => {
    event.preventDefault();
  });
};

/** The Shell's channel answers the Window's interface only, in its main frame. */
export const assertFromInterface = (event: IpcMainInvokeEvent, window: BrowserWindow): void => {
  const contents = window.webContents;
  if (
    event.sender !== contents ||
    event.senderFrame !== contents.mainFrame ||
    !isInterface(event.senderFrame.url)
  ) {
    throw new Error("The Shell's channel answers the Window's interface only.");
  }
};

const openWebAddressInBrowser = (address: string) => {
  if (URL.canParse(address) && ["http:", "https:"].includes(new URL(address).protocol)) {
    void shell.openExternal(address);
  }
};

const keepToInterface = (contents: WebContents) => {
  contents.on("will-frame-navigate", (event) => {
    if (!isInterface(event.url)) {
      event.preventDefault();
      if (event.isMainFrame) {
        openWebAddressInBrowser(event.url);
      }
    }
  });
  contents.on("will-redirect", (event) => {
    if (!isInterface(event.url)) {
      event.preventDefault();
    }
  });
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
  contents.on("will-prevent-unload", (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openWebAddressInBrowser(url);
    return { action: "deny" };
  });
};

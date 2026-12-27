/**
 * The safety settings of the Window, all in this one file and none left to Electron's
 * default: what the Window's page can reach on the Host machine is the bundled interface,
 * the connection to its Host, and the Shell's channel, and nothing else.
 */
import { app, shell } from "electron";
import type {
  BrowserWindow,
  CustomScheme,
  IpcMainEvent,
  IpcMainInvokeEvent,
  Session,
  WebContents,
  WebPreferences,
} from "electron";

/** The interface is served under its own scheme, never from `file:`. */
export const interfaceScheme = "dm-bench";
const interfaceHost = "window";
const interfacePath = "/index.html";

/** The address of the Window's interface. */
export const interfaceUrl = `${interfaceScheme}://${interfaceHost}${interfacePath}`;

/** Whether an address is the Window's interface, with any query or fragment. */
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

/** The settings of the Window's page. */
export const windowPreferences = (preload: string): WebPreferences => ({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  // The preload offers the Shell's channel and nothing else.
  preload,
  experimentalFeatures: false,
  enableWebSQL: false,
  plugins: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
});

/**
 * The content security policy of the interface: its own bundled scripts, styles, images and
 * fonts, and the connection to its Host. Nothing else loads, connects or frames. Its scripts
 * may compile WebAssembly, which the highlighter that colours code in an answer is written
 * in; that allows no `eval` of script.
 */
export const contentSecurityPolicy = (hostUrl: string): string => {
  const host = new URL(hostUrl);
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${host.protocol}//${host.host}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
};

/**
 * Settings that hold for the whole Shell, made before it is ready: every page sandboxed,
 * and each new page's navigation and windows kept to the interface.
 */
export const secureShell = (): void => {
  app.enableSandbox();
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

/** Whether a message on the Shell's channel comes from the Window's interface, in its main frame. */
export const isFromInterface = (
  event: IpcMainEvent | IpcMainInvokeEvent,
  window: BrowserWindow,
): boolean => {
  const contents = window.webContents;
  return (
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    isInterface(event.senderFrame.url)
  );
};

/** The Shell's channel answers the Window's interface only, in its main frame. */
export const assertFromInterface = (event: IpcMainInvokeEvent, window: BrowserWindow): void => {
  if (!isFromInterface(event, window)) {
    throw new Error("The Shell's channel answers the Window's interface only.");
  }
};

// Only web addresses are handed to the user's browser; no file, script or app address.
const openInBrowser = (address: string) => {
  if (URL.canParse(address) && ["http:", "https:"].includes(new URL(address).protocol)) {
    void shell.openExternal(address);
  }
};

// Navigating away from the interface is refused, in the page and in any frame; a link that
// leads away opens in the user's browser. A new window is refused the same way. The page
// cannot keep itself open when the Window closes.
const keepToInterface = (contents: WebContents) => {
  contents.on("will-frame-navigate", (event) => {
    if (!isInterface(event.url)) {
      event.preventDefault();
      if (event.isMainFrame) {
        openInBrowser(event.url);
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
    openInBrowser(url);
    return { action: "deny" };
  });
};

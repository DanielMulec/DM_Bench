import { app, shell } from "electron";
import type {
  BrowserWindow,
  CustomScheme,
  IpcMainInvokeEvent,
  Session,
  WebContents,
  WebPreferences,
} from "electron";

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

export const secureShell = (): void => {
  if (!app.commandLine.hasSwitch("no-sandbox")) {
    app.enableSandbox();
  }
  app.on("web-contents-created", (_event, contents) => {
    keepToInterface(contents);
  });
};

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

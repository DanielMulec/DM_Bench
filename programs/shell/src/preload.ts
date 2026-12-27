import type { ShellChannel, shellChannelName } from "@dm-bench/core/client";
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";

import { channelMessages } from "./channel-names.ts";

/*
 * A sandboxed preload can load no file of its own, so it is bundled into one script, and the
 * Core's channel is named here by type only:
 * https://www.electronjs.org/docs/latest/tutorial/sandbox
 */
const name: typeof shellChannelName = "dmBenchShell";

let lastToldInFront: { readonly told: unknown } | undefined;
const inFrontFollowers = new Set<(told: unknown) => void>();
ipcRenderer.on(channelMessages.windowInFront, (_event: IpcRendererEvent, told: unknown) => {
  lastToldInFront = { told };
  for (const follower of inFrontFollowers) {
    follower(told);
  }
});

const notificationClickFollowers = new Set<(tag: unknown) => void>();
ipcRenderer.on(channelMessages.notificationClicked, (_event: IpcRendererEvent, tag: unknown) => {
  for (const follower of notificationClickFollowers) {
    follower(tag);
  }
});

const channel: ShellChannel = {
  hostAddress: () => ipcRenderer.invoke(channelMessages.hostAddress),
  pickFolder: () => ipcRenderer.invoke(channelMessages.pickFolder),
  followWindowInFront: (listener) => {
    inFrontFollowers.add(listener);
    if (lastToldInFront !== undefined) {
      listener(lastToldInFront.told);
    }
    return () => {
      inFrontFollowers.delete(listener);
    };
  },
  showNotification: (notification) =>
    ipcRenderer.invoke(channelMessages.showNotification, notification),
  followNotificationClicks: (listener) => {
    notificationClickFollowers.add(listener);
    return () => {
      notificationClickFollowers.delete(listener);
    };
  },
};

contextBridge.exposeInMainWorld(name, channel);

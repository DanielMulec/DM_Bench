/**
 * The preload of the Window's page. It offers the page the Shell's channel and nothing
 * else: the Host's address with the Window's access, the system's folder picker, whether
 * the Window is visible and in front, and system notifications with the clicks on them.
 *
 * It runs sandboxed, so it is bundled into one script before the Shell starts; the Core's
 * channel is named here by type only, so that nothing of it is bundled.
 */
import type { ShellChannel, shellChannelName } from "@dm-bench/core/client";
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";

import { channelMessages } from "./channel-names.ts";

const name: typeof shellChannelName = "dmBenchShell";

// Electron hands over each answer untyped; the Core decodes it before it uses it.

// What the Shell told last of whether the Window is in front, and who follows it. The Shell
// tells it at each load of the page, after this preload has run, and at every change.
let toldInFront: { readonly told: unknown } | undefined;
const followers = new Set<(told: unknown) => void>();
ipcRenderer.on(channelMessages.windowInFront, (_event: IpcRendererEvent, told: unknown) => {
  toldInFront = { told };
  for (const follower of followers) {
    follower(told);
  }
});

// Who follows the clicks on notifications. A click that no one follows is gone.
const clickFollowers = new Set<(tag: unknown) => void>();
ipcRenderer.on(channelMessages.notificationClicked, (_event: IpcRendererEvent, tag: unknown) => {
  for (const follower of clickFollowers) {
    follower(tag);
  }
});

const channel: ShellChannel = {
  hostAddress: () => ipcRenderer.invoke(channelMessages.hostAddress),
  pickFolder: () => ipcRenderer.invoke(channelMessages.pickFolder),
  followWindowInFront: (listener) => {
    followers.add(listener);
    if (toldInFront !== undefined) {
      listener(toldInFront.told);
    }
    return () => {
      followers.delete(listener);
    };
  },
  showNotification: (notification) =>
    ipcRenderer.invoke(channelMessages.showNotification, notification),
  followNotificationClicks: (listener) => {
    clickFollowers.add(listener);
    return () => {
      clickFollowers.delete(listener);
    };
  },
};

contextBridge.exposeInMainWorld(name, channel);

/**
 * The preload of the Window's page. It offers the page the Shell's channel and nothing
 * else: the Host's address with the Window's access, the system's folder picker, and whether
 * the Window is visible and in front.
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
const channel: ShellChannel = {
  hostAddress: () => ipcRenderer.invoke(channelMessages.hostAddress),
  pickFolder: () => ipcRenderer.invoke(channelMessages.pickFolder),
  // The Shell tells it on the same way as every change after it, so that none overtakes it.
  followWindowInFront: (listener) => {
    const told = (_event: IpcRendererEvent, inFront: unknown) => listener(inFront);
    ipcRenderer.on(channelMessages.windowInFront, told);
    ipcRenderer.send(channelMessages.followWindowInFront);
    return () => {
      ipcRenderer.removeListener(channelMessages.windowInFront, told);
    };
  },
};

contextBridge.exposeInMainWorld(name, channel);

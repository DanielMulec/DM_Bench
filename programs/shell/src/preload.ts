/**
 * The preload of the Window's page. It offers the page the Shell's channel and nothing
 * else: the Host's address with the Window's access, and the system's folder picker.
 *
 * It runs sandboxed, so it is bundled into one script before the Shell starts; the Core's
 * channel is named here by type only, so that nothing of it is bundled.
 */
import type { ShellChannel, shellChannelName } from "@dm-bench/core/client";
import { contextBridge, ipcRenderer } from "electron";

import { channelMessages } from "./channel-names.ts";

const name: typeof shellChannelName = "dmBenchShell";

// Electron hands over each answer untyped; the Core decodes it before it uses it.
const channel: ShellChannel = {
  hostAddress: () => ipcRenderer.invoke(channelMessages.hostAddress),
  pickFolder: () => ipcRenderer.invoke(channelMessages.pickFolder),
};

contextBridge.exposeInMainWorld(name, channel);

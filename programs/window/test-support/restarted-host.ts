import { commands } from "vite-plus/test/browser";

import type { HostOptions, RunningHost } from "./hosts.ts";

/**
 * Stops the Host and has `start` start the next one on its Data Folder, at the address and with the
 * access its Window knows, playing `recording`.
 */
export const restartedHost = async (
  { access, dataFolder, port, url }: RunningHost,
  start: (options: HostOptions) => Promise<RunningHost>,
  recording: string,
): Promise<RunningHost> => {
  await commands.stopHost(url);
  return start({ recording, dataFolder, port, access });
};

import { commands } from "vite-plus/test/browser";

import type { HostOptions, RunningHost } from "./hosts.ts";

export const restartedHost = async (
  { access, dataFolder, port, url }: RunningHost,
  start: (options: HostOptions) => Promise<RunningHost>,
  recording: string,
): Promise<RunningHost> => {
  await commands.stopHost(url);
  return start({ recording, dataFolder, port, access });
};

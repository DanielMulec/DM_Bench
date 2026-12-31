import { stdout } from "node:process";

import { runCommand } from "./command.ts";
import { describeEnding, endCopy } from "./development-copy.ts";
import { openRunFolder } from "./run-folder.ts";

const usage = `stop.ts <run folder>
Quits the run's Development Copy, and exits 1 when a process of it was left.`;

await runCommand(usage, async ([folder, ...rest]) => {
  if (folder === undefined || rest.length > 0) {
    return undefined;
  }
  const ended = await endCopy(openRunFolder(folder), "quit");
  stdout.write(describeEnding("quit", ended));
  return ended.left.length === 0 ? 0 : 1;
});

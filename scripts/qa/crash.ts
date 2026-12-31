import { stdout } from "node:process";

import { runCommand } from "./command.ts";
import { describeEnding, endCopy } from "./development-copy.ts";
import type { Ending } from "./development-copy.ts";
import { openRunFolder } from "./run-folder.ts";

const endings: ReadonlyMap<string | undefined, Ending> = new Map([
  ["shell", "crash the Shell"],
  ["host", "crash the Host"],
]);

const usage = `crash.ts <run folder> shell|host
Kills the Shell or the Host of the run's Development Copy, and exits 1 when another process of it
outlived that.`;

await runCommand(usage, async ([folder, which, ...rest]) => {
  const ending = endings.get(which);
  if (folder === undefined || ending === undefined || rest.length > 0) {
    return undefined;
  }
  const ended = await endCopy(openRunFolder(folder), ending);
  stdout.write(describeEnding(ending, ended));
  return ended.left.length === 0 ? 0 : 1;
});

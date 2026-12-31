import { stdout } from "node:process";

import { runCommand } from "./command.ts";
import { startCopy } from "./development-copy.ts";
import { openRunFolder } from "./run-folder.ts";

const usage = `start.ts <run folder> [<Shell switch>...]
Starts a Development Copy with its Window hidden, on the Data Folder <run folder>/data. With a switch
that \`pnpm dev\` does not have, such as --no-modules, it starts the copy that was built last.`;

await runCommand(usage, async ([folder, ...switches]) => {
  if (folder === undefined) {
    return undefined;
  }
  const run = openRunFolder(folder);
  const { log, port, shell } = await startCopy(run, switches);
  stdout.write(
    `Shell process ${shell}, debugging port ${port}, Data Folder ${run.dataFolder}, log ${log}\n`,
  );
  return 0;
});

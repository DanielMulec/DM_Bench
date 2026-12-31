import { argv, exit, stderr } from "node:process";

import { runToEnd } from "./run-to-end.ts";
import { holdSoloLock } from "./solo/hold.ts";

const usage = `Runs a heavy command alone on this Mac, once no other checkout runs one:
node scripts/solo.ts <command...>
In CI, and below a process that holds the lock already, it only runs the command.
`;

const command = argv.slice(2);
if (command.length === 0) {
  stderr.write(usage);
  exit(2);
}
exit(await runToEnd(command, { env: await holdSoloLock() }));

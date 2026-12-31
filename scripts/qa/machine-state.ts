import { readFileSync, writeFileSync } from "node:fs";
import { stdout } from "node:process";

import { runCommand } from "./command.ts";
import { leftSince, machineStateNow, readMachineState } from "./machine.ts";

const usage = `machine-state.ts before|after <state file>
Notes the processes, the temporary files and the Harness's own files before a QA run. After it, prints
what came since, and exits 1 where that is anything.`;

await runCommand(usage, async ([when, file, ...rest]) => {
  if (file === undefined || rest.length > 0) {
    return undefined;
  }
  switch (when) {
    case "before":
      writeFileSync(file, JSON.stringify(await machineStateNow()), { flag: "wx" });
      return 0;
    case "after": {
      const left = await leftSince(readMachineState(readFileSync(file, "utf8")));
      stdout.write(
        left.length === 0 ? "Nothing was left.\n" : left.map((each) => `left: ${each}\n`).join(""),
      );
      return left.length === 0 ? 0 : 1;
    }
    default:
      return undefined;
  }
});

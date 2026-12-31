import { globSync } from "node:fs";
import { argv, execPath, exit } from "node:process";

import { runToEnd } from "./run-to-end.ts";

const [first, ...others] = argv.slice(2);
const given = first === "--" || first === undefined ? others : [first, ...others];
const namesSome = given.some((each) => !each.startsWith("-"));

if (!namesSome) {
  const extensions = await runToEnd([
    execPath,
    "--test",
    ...globSync(".pi/extensions/*/*.test.ts"),
  ]);
  if (extensions !== 0) {
    exit(extensions);
  }
}
exit(await runToEnd(["effect-tsgo", "vp", "test", "run", ...given]));

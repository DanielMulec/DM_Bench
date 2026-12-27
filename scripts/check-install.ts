import { lstatSync } from "node:fs";
import { stderr } from "node:process";

const installed = lstatSync("node_modules", { throwIfNoEntry: false });
if (installed?.isSymbolicLink() === true) {
  stderr.write(
    "This checkout's node_modules is a link to another checkout's packages: the workspace's packages resolve into that checkout, and `pnpm install` here writes into it. Remove the link and install this checkout's own: `rm node_modules && pnpm install`.\n",
  );
  process.exit(1);
}

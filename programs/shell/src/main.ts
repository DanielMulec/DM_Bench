import { app } from "electron";
import { join } from "node:path";

import { partsInSource } from "./parts.ts";
import { runShell } from "./shell.ts";
import { versionOfPackage } from "./version-stamp.ts";

const shellPackage = app.getAppPath();
runShell(partsInSource(shellPackage), versionOfPackage(join(shellPackage, "../../package.json")));

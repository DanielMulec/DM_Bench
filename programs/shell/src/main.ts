import { app } from "electron";

import { partsInSource } from "./parts.ts";
import { runShell } from "./shell.ts";

runShell(partsInSource(app.getAppPath()));

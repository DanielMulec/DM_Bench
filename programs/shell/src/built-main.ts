import { app } from "electron";

import { partsBeside } from "./parts.ts";
import { runShell } from "./shell.ts";

runShell(partsBeside(import.meta.dirname), app.getVersion());

import { partsBeside } from "./parts.ts";
import { runShell } from "./shell.ts";

runShell(partsBeside(import.meta.dirname));

import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { argv, stdin } from "node:process";

const [path = "", kept = ""] = argv.slice(2);

stdin.resume().once("close", () => {
  if (existsSync(path) && readFileSync(path).equals(readFileSync(join(kept, "broken")))) {
    copyFileSync(join(kept, "before"), path);
  }
  rmSync(kept, { recursive: true, force: true });
});

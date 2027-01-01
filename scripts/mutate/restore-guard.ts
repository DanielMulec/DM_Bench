import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { argv, stdin, stdout } from "node:process";
import { text } from "node:stream/consumers";

import { replaceFile, temporaryBeside } from "../replace-file.ts";
import { disarmed, ready } from "./guard-words.ts";

const [path = "", kept = ""] = argv.slice(2);
const writer = basename(kept);
const before = readFileSync(join(kept, "before"));
const broken = readFileSync(join(kept, "broken"));

const isBackAsItWas = (): boolean => {
  rmSync(temporaryBeside(path, writer), { recursive: true, force: true });
  const now = existsSync(path) ? readFileSync(path) : undefined;
  if (now?.equals(broken) === true) {
    replaceFile(path, before, writer);
    return true;
  }
  return now?.equals(before) === true;
};

stdout.on("error", () => undefined).write(ready);
if ((await text(stdin)) === disarmed || isBackAsItWas()) {
  rmSync(kept, { recursive: true, force: true });
}

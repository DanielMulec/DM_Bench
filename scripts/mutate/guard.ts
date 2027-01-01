import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { limited } from "../launch-test/limits.ts";
import { disarmed, ready } from "./guard-words.ts";

const guardLimitMillis = 20_000;

export interface Guard {
  /** The writer (`replaceFile`) whose unfinished file it removes. */
  readonly writer: string;
  /** Resolves once the guard has ended, so that it no longer touches the file. */
  readonly disarm: () => Promise<void>;
}

export const guardFile = async (path: string, before: Buffer, broken: Buffer): Promise<Guard> => {
  const kept = mkdtempSync(join(tmpdir(), "dm-bench-mutate-"));
  writeFileSync(join(kept, "before"), before);
  writeFileSync(join(kept, "broken"), broken);
  const guard = spawn(
    process.execPath,
    [join(import.meta.dirname, "restore-guard.ts"), path, kept],
    { detached: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  const ended = new Promise<void>((settle) => {
    guard.once("error", () => settle());
    guard.once("exit", () => settle());
  });
  guard.stdin.on("error", () => undefined);
  const giveUp = (reason: string, cause: unknown): never => {
    guard.kill("SIGKILL");
    rmSync(kept, { recursive: true, force: true });
    throw new Error(`The process that would put the file back ${reason}.`, { cause });
  };
  try {
    const said = Promise.race([once(guard.stdout, "data").then(String), ended]);
    if ((await limited(said, guardLimitMillis)) !== ready) {
      throw new Error("it ended");
    }
  } catch (error) {
    giveUp("did not start", error);
  }
  return {
    writer: basename(kept),
    disarm: async () => {
      guard.stdin.end(disarmed);
      await limited(ended, guardLimitMillis).catch((error: unknown) =>
        giveUp("did not end", error),
      );
    },
  };
};

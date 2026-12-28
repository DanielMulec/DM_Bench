import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";

const execFileWithin = promisify(execFile);

/**
 * Whether a process runs whose executable lies inside the folder, by the path `ps` names for each
 * process. Fails when `ps` fails, so that a copy is never taken for one that does not run.
 */
export const processRunsIn = async (folder: string): Promise<boolean> => {
  const prefixes = [...new Set([folder, realpathSync(folder)])].map(
    (path) => `${path.replace(/\/+$/u, "")}/`,
  );
  const { stdout } = await execFileWithin("ps", ["-A", "-ww", "-o", "comm="], {
    env: { ...process.env, LC_ALL: "C" },
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout
    .split("\n")
    .some((line) => prefixes.some((prefix) => line.trimStart().startsWith(prefix)));
};

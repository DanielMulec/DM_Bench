import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";

const execFileWithin = promisify(execFile);

const row = /^\s*(\d+) (.+)$/u;

/**
 * Whether a process runs whose executable lies inside the folder, by the path `ps` names for each
 * process. Fails when the listing is not one `ps` would give, so that a copy is never taken for
 * one that does not run.
 */
export const processRunsIn = async (folder: string): Promise<boolean> => {
  const prefixes = [...new Set([folder, realpathSync(folder)])].map(
    (path) => `${path.replace(/\/+$/u, "")}/`,
  );
  const { stdout } = await execFileWithin("/bin/ps", ["-A", "-ww", "-o", "pid=,comm="], {
    env: { ...process.env, LC_ALL: "C" },
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
  const listed = stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [, pid, path] = row.exec(line) ?? [];
      if (pid === undefined || path === undefined) {
        throw new Error(`ps printed a line that is no process: ${line}`);
      }
      return { pid: Number(pid), path };
    });
  if (!listed.some(({ pid }) => pid === process.pid)) {
    throw new Error("ps did not list the process that asked it");
  }
  return listed.some(({ path }) => prefixes.some((prefix) => path.startsWith(prefix)));
};

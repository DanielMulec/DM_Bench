import { execFileSync } from "node:child_process";

import type { readProcesses } from "../launch-test/processes.ts";

type Processes = Awaited<ReturnType<typeof readProcesses>>;

/** Whether `ancestor` started `pid`, directly or through processes between them. */
export const isAbove = (processes: Processes, ancestor: number, pid: number): boolean => {
  const parents = new Map(processes.map((each) => [each.pid, each.parent]));
  const climbed = new Set<number>();
  let at = parents.get(pid);
  while (at !== undefined && at !== ancestor && !climbed.has(at)) {
    climbed.add(at);
    at = parents.get(at);
  }
  return at === ancestor;
};

const folderOf = (pid: number): string => {
  try {
    const listed = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    return /^n(.+)$/mu.exec(listed)?.[1] ?? "an unknown folder";
  } catch {
    return "an unknown folder";
  }
};

/** What a queued run prints of the process that holds the lock. */
export const describeHolder = (
  processes: Processes,
  pid: number | undefined,
  heldForMillis: number,
): string => {
  const held = `for ${Math.max(0, Math.round(heldForMillis / 1000))} s`;
  if (pid === undefined) {
    return `Waiting for the solo lock, held ${held} by a process that has not named itself yet.\n`;
  }
  const command =
    processes.find((each) => each.pid === pid)?.command ?? "a command that just ended";
  return `Waiting for the solo lock, held ${held} by process ${pid} in ${folderOf(pid)}: ${command}\n`;
};

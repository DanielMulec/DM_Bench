import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { addDescendants, kill, stillRunning } from "./processes.ts";
import type { SeenProcess } from "./processes.ts";

const started: Array<number> = [];

// A shell that starts `sleep` in the background and prints its id.
const shellWithSleep = async (): Promise<{
  readonly shell: ChildProcess;
  readonly sleep: number;
}> => {
  const shell = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [chunk]: ReadonlyArray<unknown> = await once(shell.stdout, "data");
  const sleep = Number(String(chunk).trim());
  started.push(shell.pid ?? 0, sleep);
  return { shell, sleep };
};

afterEach(() => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      continue;
    }
  }
});

describe("the processes a launch test started", () => {
  it("are found below the app's process, and found running once their parent is gone", async () => {
    const { shell, sleep } = await shellWithSleep();
    const seen = new Map<number, SeenProcess>();

    addDescendants(process.pid, seen);
    const ended = once(shell, "exit");
    shell.kill("SIGKILL");
    await ended;

    expect([...seen.keys()]).toEqual(expect.arrayContaining([shell.pid, sleep]));
    expect(seen.get(sleep)?.command).toMatch(/sleep 60/u);
    expect(stillRunning(seen).map(({ pid }) => pid)).toEqual([sleep]);
  });

  it("count as running only under the command line they were seen with", async () => {
    const { sleep } = await shellWithSleep();
    const seen = new Map([[sleep, { pid: sleep, command: "another program" }]]);

    expect(stillRunning(seen)).toEqual([]);
  });

  it("are killed by their id, also one that ended meanwhile", async () => {
    const { shell, sleep } = await shellWithSleep();
    const ended = once(shell, "exit");
    const shellPid = shell.pid ?? 0;
    shell.kill("SIGKILL");
    await ended;

    expect(() => {
      kill([
        { pid: sleep, command: "sleep 60" },
        { pid: shellPid, command: "/bin/sh" },
      ]);
    }).not.toThrow();
  });
});

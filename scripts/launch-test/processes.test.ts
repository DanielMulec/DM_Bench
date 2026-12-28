import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  addDescendants,
  identityOf,
  killAndConfirm,
  readProcesses,
  stillRunning,
} from "./processes.ts";
import type { SeenProcess } from "./processes.ts";

const started: Array<ChildProcess> = [];
const orphans: Array<number> = [];

const shellWithSleep = async (): Promise<{
  readonly shell: ChildProcess;
  readonly shellPid: number;
  readonly sleep: number;
}> => {
  const shell = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  started.push(shell);
  const [line]: ReadonlyArray<unknown> = await once(
    createInterface({ input: shell.stdout }),
    "line",
  );
  const sleep = Number(line);
  const shellPid = shell.pid;
  if (!/^\d+$/u.test(String(line)) || shellPid === undefined) {
    throw new Error(`The shell gave no process id: ${String(line)}`);
  }
  orphans.push(sleep);
  return { shell, shellPid, sleep };
};

const ended = async (shell: ChildProcess) => {
  const exit = once(shell, "exit");
  shell.kill("SIGKILL");
  await exit;
};

afterEach(async () => {
  for (const shell of started.splice(0)) {
    shell.kill("SIGKILL");
  }
  const seen = new Map<string, SeenProcess>();
  const rows = await readProcesses();
  for (const row of rows.filter(({ pid }) => orphans.includes(pid))) {
    seen.set(identityOf(row), row);
  }
  orphans.length = 0;
  await killAndConfirm([...seen.values()], 5000);
});

describe("the processes a launch test started", () => {
  it("are found below the app's process, and found running once their parent is gone", async () => {
    const { shell, shellPid, sleep } = await shellWithSleep();
    const seen = new Map<string, SeenProcess>();

    addDescendants(await readProcesses(), shellPid, seen);
    await ended(shell);
    const running = stillRunning(await readProcesses(), seen);

    expect([...seen.values()].map(({ pid }) => pid)).toEqual(
      expect.arrayContaining([shellPid, sleep]),
    );
    expect(running.map(({ pid }) => pid)).toEqual([sleep]);
    expect(running[0]?.command).toMatch(/sleep 60/u);
  });

  it("count as running only as the process that was seen, not a later one of the same id", async () => {
    const { sleep } = await shellWithSleep();
    const now = (await readProcesses()).find(({ pid }) => pid === sleep);
    const earlier = { pid: sleep, started: "Thu Jan 1 00:00:00 1970", command: "sleep 60" };
    const seen = new Map([[identityOf(earlier), earlier]]);

    expect(now).toBeDefined();
    expect(stillRunning(await readProcesses(), seen)).toEqual([]);
  });

  it("are killed by their id, and confirmed ended", async () => {
    const { shell, shellPid } = await shellWithSleep();
    const seen = new Map<string, SeenProcess>();
    addDescendants(await readProcesses(), shellPid, seen);
    await ended(shell);

    const survivors = await killAndConfirm([...seen.values()], 5000);

    expect(survivors).toEqual([]);
    expect(stillRunning(await readProcesses(), seen)).toEqual([]);
  });
});

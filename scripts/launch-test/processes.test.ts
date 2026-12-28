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

const fixtureLimitMillis = 5000;

const shells: Array<ChildProcess> = [];
const sleeps = new Map<string, SeenProcess>();

const shellWithSleep = async (): Promise<{
  readonly shell: ChildProcess;
  readonly shellPid: number;
  readonly sleep: SeenProcess;
}> => {
  const shell = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  shells.push(shell);
  const [line]: ReadonlyArray<unknown> = await once(
    createInterface({ input: shell.stdout }),
    "line",
    {
      signal: AbortSignal.timeout(fixtureLimitMillis),
    },
  );
  const shellPid = shell.pid;
  if (!/^\d+$/u.test(String(line)) || shellPid === undefined) {
    throw new Error(`The shell gave no process id: ${String(line)}`);
  }
  const sleep = (await readProcesses()).find(({ pid }) => pid === Number(line));
  if (sleep === undefined) {
    throw new Error(`ps does not list the shell's sleep ${String(line)}`);
  }
  sleeps.set(identityOf(sleep), sleep);
  return { shell, shellPid, sleep };
};

const ended = async (shell: ChildProcess) => {
  const exit = once(shell, "exit", { signal: AbortSignal.timeout(fixtureLimitMillis) });
  shell.kill("SIGKILL");
  await exit;
};

afterEach(async () => {
  for (const shell of shells.splice(0)) {
    shell.kill("SIGKILL");
  }
  await killAndConfirm(new Map(sleeps), performance.now() + fixtureLimitMillis);
  sleeps.clear();
});

describe("the processes a launch test started", () => {
  it("are found below the Shell's process, and found running once their parent is gone", async () => {
    const { shell, shellPid, sleep } = await shellWithSleep();
    const seen = new Map<string, SeenProcess>();

    addDescendants(await readProcesses(), shellPid, seen);
    await ended(shell);
    const running = stillRunning(await readProcesses(), seen);

    expect([...seen.values()].map(({ pid }) => pid)).toEqual(
      expect.arrayContaining([shellPid, sleep.pid]),
    );
    expect(running.map(identityOf)).toEqual([identityOf(sleep)]);
    expect(sleep.command).toMatch(/sleep 60/u);
  });

  it("count as running only as the process that was seen, not a later one of the same id", async () => {
    const { sleep } = await shellWithSleep();
    const earlier = { pid: sleep.pid, started: "Thu Jan 1 00:00:00 1970", command: "sleep 60" };

    expect(stillRunning(await readProcesses(), new Map([[identityOf(earlier), earlier]]))).toEqual(
      [],
    );
  });

  it("are killed by their id, and confirmed ended", async () => {
    const { shell, shellPid } = await shellWithSleep();
    const seen = new Map<string, SeenProcess>();
    addDescendants(await readProcesses(), shellPid, seen);
    await ended(shell);

    const unconfirmed = await killAndConfirm(seen, performance.now() + fixtureLimitMillis);

    expect(unconfirmed).toEqual({ running: [], errors: [] });
    expect(stillRunning(await readProcesses(), seen)).toEqual([]);
  });
});

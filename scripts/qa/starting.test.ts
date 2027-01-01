/** Starts and ends of a stand-in for the Development Copy: real processes, but no Electron. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { identityOf, readProcesses } from "../launch-test/processes.ts";
import { thisMachine } from "../solo/lock.ts";
import { endCopy, startCopy } from "./development-copy.ts";
import { openRunFolder } from "./run-folder.ts";
import type { RunFolder } from "./run-folder.ts";

let folder = "";
let run: RunFolder;
let path = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-qa-start-test-"));
  run = openRunFolder(join(folder, "run"), folder);
  path = process.env["PATH"] ?? "";
});

const isAlive = thisMachine.isRunning;
/** The process ids noted whole; 0, which an empty line would read as, is this test's own group. */
const pids = (): ReadonlyArray<number> => {
  const noted = existsSync(join(folder, "pids")) ? readFileSync(join(folder, "pids"), "utf8") : "";
  return [...noted.matchAll(/^[1-9]\d*(?=\n)/gmu)].map(([pid]) => Number(pid));
};

afterEach(() => {
  vi.restoreAllMocks();
  process.env["PATH"] = path;
  for (const pid of pids().filter(isAlive)) {
    process.kill(pid, "SIGKILL");
  }
  rmSync(folder, { recursive: true, force: true });
});

/**
 * A launcher that starts a Shell, which starts a Host, each detached and noted in `pids`. The Host
 * outlives the Shell where it is `stubborn`.
 */
const standIn = (does: "comes up" | "is stubborn" | "never opens its port" = "comes up") => {
  const script = join(folder, "stand-in.cjs");
  writeFileSync(
    script,
    `const { spawn } = require("node:child_process");
    const { appendFileSync, writeFileSync } = require("node:fs");
    const [role] = process.argv.slice(2);
    appendFileSync(${JSON.stringify(join(folder, "pids"))}, process.pid + "\\n");
    const start = (...args) => spawn(process.execPath, [__filename, ...args], { detached: true, stdio: ["pipe", "inherit", "inherit"] });
    setInterval(() => {}, 1000);
    if (role === "launcher") {
      const shell = start("shell");
      console.log("DM Bench Development Copy: Shell process " + shell.pid + ", hidden");
      process.on("SIGTERM", () => shell.kill("SIGTERM"));
      shell.once("exit", () => process.exit(0));
    } else if (role === "shell") {
      start("host", "/x/programs/host/src/main.ts", "--port", "0");
      ${does === "never opens its port" ? "" : `writeFileSync(${JSON.stringify(join(run.dataFolder, "debugging-port"))}, "4711");`}
    } else if (${does !== "is stubborn"}) {
      process.stdin.resume().once("end", () => process.exit(0));
    }`,
  );
  return [process.execPath, script, "launcher"] as const;
};

describe("a Development Copy that is started for QA", { timeout: 60_000 }, () => {
  it("is noted with its Shell and its Host, and quits as a whole", async () => {
    const up = await startCopy(run, [], standIn());
    const { host, root, shell } = run.started() ?? {};
    const rows = await readProcesses();
    const ended = await endCopy(run, "quit");

    expect([root?.pid, shell?.pid, host?.pid]).toEqual(pids());
    expect(up).toMatchObject({ port: 4711, shell: shell?.pid });
    expect(rows.map(identityOf)).toEqual(
      expect.arrayContaining([root, shell, host].map((each) => each && identityOf(each))),
    );
    expect(ended).toMatchObject({ signalled: shell?.pid, processes: 3, left: [] });
    expect(pids().filter(isAlive)).toEqual([]);
    await expect(endCopy(run, "quit")).rejects.toThrow(/No Development Copy/u);
  });

  it("is started once where two start it at the same moment, and again once it has ended", async () => {
    const command = standIn();
    const starts = await Promise.allSettled([
      startCopy(run, [], command),
      startCopy(run, [], command),
    ]);
    const third = await startCopy(run, [], command).catch(String);
    await endCopy(run, "crash the Shell");
    const again = await startCopy(run, [], command);

    expect(starts.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(String(starts.find((each) => each.status === "rejected")?.reason)).toMatch(
      /Another start .* is under way/u,
    );
    expect(third).toMatch(/still runs/u);
    expect(pids()).toHaveLength(6);
    expect(again.shell).toBe(pids()[4]);
  });

  it("leaves no process where it cannot be noted", async () => {
    const full: RunFolder = {
      ...run,
      noteStarted: () => {
        throw new Error("no space left");
      },
    };

    await expect(startCopy(full, [], standIn("never opens its port"))).rejects.toThrow(
      /did not come up: no space left/u,
    );

    expect(pids().filter(isAlive)).toEqual([]);
    expect(existsSync(run.starting)).toBe(false);
  });

  it("leaves no process where the machine's processes cannot be read", async () => {
    process.env["PATH"] = folder;

    await expect(startCopy(run, [], standIn())).rejects.toThrow(/did not come up: .*ps/u);

    await expect.poll(() => pids().filter(isAlive), { timeout: 10_000 }).toEqual([]);
  });

  it("has what outlived its Shell ended by a stop, which signals nothing else", async () => {
    await startCopy(run, [], standIn("is stubborn"));
    const { host, shell } = run.started() ?? {};
    assert(shell !== undefined, "no Shell was noted");
    process.kill(shell.pid, "SIGKILL");
    await expect.poll(() => pids().filter(isAlive), { timeout: 10_000 }).toEqual([host?.pid]);

    const ended = await endCopy(run, "quit", 500);

    expect(ended).toMatchObject({ signalled: undefined, processes: 1, left: [{ pid: host?.pid }] });
    expect(pids().filter(isAlive)).toEqual([]);
  });

  it("is ended whole where its Shell ends just before a stop signals it", async () => {
    await startCopy(run, [], standIn("is stubborn"));
    const { host, shell } = run.started() ?? {};
    assert(shell !== undefined, "no Shell was noted");
    const kill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === shell.pid && signal === "SIGTERM") {
        kill(pid, "SIGKILL");
        const deadline = performance.now() + 10_000;
        while (isAlive(pid) && performance.now() < deadline) {
          // Its launcher, another process, reaps it meanwhile.
        }
      }
      return kill(pid, signal);
    });

    const ended = await endCopy(run, "quit", 500);

    expect(ended).toMatchObject({ signalled: undefined, left: [{ pid: host?.pid }] });
    expect(pids().filter(isAlive)).toEqual([]);
  });
});

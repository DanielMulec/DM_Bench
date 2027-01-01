import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as textOf } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { describeHolder, isAbove } from "./solo/holder.ts";
import { acquire, holderOf, nameHolder, release, thisMachine, tryToTake } from "./solo/lock.ts";

const solo = join(import.meta.dirname, "solo.ts");
const endedPid = 2 ** 30;

let folder = "";
let lock = "";
const children: Array<ChildProcess> = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-solo-test-"));
  lock = join(folder, "lock");
});

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
  rmSync(folder, { recursive: true, force: true });
});

const heldBy = (pid: number) => {
  mkdirSync(lock);
  writeFileSync(join(lock, "pid"), `${pid}\n`);
};

/** A clock that moves only as the wait sleeps, and does `meanwhile` with the seconds passed. */
const waiting = (meanwhile: (seconds: number) => void = () => undefined) => {
  const began = performance.timeOrigin + performance.now();
  const reports: Array<number> = [];
  let passed = 0;
  return {
    reports,
    isRunning: thisMachine.isRunning,
    now: () => began + passed,
    sleep: async (millis: number) => {
      passed += millis;
      if (passed > 600_000) {
        throw new Error("The lock was not taken within ten minutes of the test's clock.");
      }
      meanwhile(passed / 1000);
    },
    report: () => {
      reports.push(passed / 1000);
    },
  };
};

describe("the solo lock", () => {
  it("is taken when free, names its holder, and is given back only by it", async () => {
    await acquire(lock, 11, waiting());

    expect(readFileSync(join(lock, "pid"), "utf8")).toBe("11\n");
    release(lock, 12);
    expect(holderOf(lock)).toBe(11);
    release(lock, 11);
    expect(existsSync(lock)).toBe(false);
  });

  it("is taken beside a link of the holder's name, whose target stays as it is", () => {
    const theirs = join(folder, "theirs");
    writeFileSync(theirs, "theirs");
    symlinkSync(theirs, `${lock}.pid-11`);

    expect(tryToTake(lock, 11, thisMachine)).toBe(true);

    expect(readFileSync(theirs, "utf8")).toBe("theirs");
    expect(readdirSync(folder).toSorted()).toEqual(["lock", "lock.pid-11", "theirs"]);
  });

  it("is waited for while its holder runs, with a report at once and every 30 seconds", async () => {
    heldBy(process.pid);
    const wait = waiting((seconds) => {
      if (seconds === 70) {
        release(lock, process.pid);
      }
    });

    await acquire(lock, 11, wait);

    expect(wait.reports).toEqual([0, 30, 60]);
    expect(holderOf(lock)).toBe(11);
  });

  it("is taken over at once from a holder that has ended", async () => {
    heldBy(endedPid);
    const wait = waiting();

    await acquire(lock, 11, wait);

    expect(wait.reports).toEqual([]);
    expect(holderOf(lock)).toBe(11);
  });

  it("is taken over when it names no holder for ten seconds, and not before", async () => {
    mkdirSync(lock);
    let seconds = 0;

    await acquire(
      lock,
      11,
      waiting((passed) => {
        seconds = passed;
      }),
    );

    expect(seconds).toBeGreaterThanOrEqual(10);
    expect(seconds).toBeLessThan(13);
    expect(holderOf(lock)).toBe(11);
  });

  it("is waited for no longer once the wait is stopped, and is not taken then", async () => {
    heldBy(process.pid);
    const stopping = new AbortController();
    const wait = waiting((seconds) => {
      if (seconds === 3) {
        release(lock, process.pid);
        stopping.abort(new Error("stopped"));
      }
    });

    await expect(acquire(lock, 11, wait, stopping.signal)).rejects.toThrow("stopped");
    await expect(acquire(lock, 11, wait, stopping.signal)).rejects.toThrow("stopped");

    expect(existsSync(lock)).toBe(false);
  });
});

const { now } = thisMachine;
const elevenSecondsOn = () => now() + 11_000;

describe("the solo lock among several that wait", () => {
  const alive = new Set([11, 22, 33]);
  /** Tries for the lock as `pid`, and does `meanwhile` as it has learnt that a holder ended. */
  const tries = (pid: number, meanwhile: () => void = () => undefined, clock = now) => {
    let waits = [meanwhile];
    return tryToTake(lock, pid, {
      now: clock,
      isRunning: (holder) => {
        if (alive.has(holder)) {
          return true;
        }
        const [does] = waits;
        waits = [];
        does?.();
        return false;
      },
    });
  };

  it("stays with the one that took it over while another still saw the ended holder", () => {
    heldBy(endedPid);
    const taken: Record<string, boolean> = {};

    taken["first"] = tries(11, () => {
      taken["second"] = tries(22);
      taken["third"] = tries(33);
    });

    expect(taken).toEqual({ first: false, second: true, third: false });
    expect(holderOf(lock)).toBe(22);
    expect(readdirSync(folder)).toEqual(["lock"]);
  });

  it("is cleared by one at a time, also once the one that cleared it before has died", () => {
    heldBy(endedPid);
    mkdirSync(`${lock}.clearing`);
    writeFileSync(join(`${lock}.clearing`, "pid"), "22\n");

    const whileOneClears = tries(11);
    writeFileSync(join(`${lock}.clearing`, "pid"), `${endedPid}\n`);
    const onceThatDied = tries(11);

    expect([whileOneClears, onceThatDied]).toEqual([false, true]);
    expect(holderOf(lock)).toBe(11);
    expect(readdirSync(folder)).toEqual(["lock"]);
  });

  it("is not named by one that stood still between making it and naming itself", () => {
    mkdirSync(lock);

    const second = tries(22, undefined, elevenSecondsOn);
    const first = nameHolder(lock, 11);
    const third = tries(33, undefined, elevenSecondsOn);

    expect([second, first, third]).toEqual([true, false, false]);
    expect(holderOf(lock)).toBe(22);
  });

  it("is taken over from a file that names no process, and not from one just made", () => {
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), "");

    expect(tries(11)).toBe(false);
    expect(tries(11, undefined, elevenSecondsOn)).toBe(true);
    expect(holderOf(lock)).toBe(11);
  });
});

const row = (pid: number, parent: number, command = "") => ({
  pid,
  parent,
  command,
  started: "",
  zombie: false,
});

describe("what a queued run says", () => {
  it("names the holder, its folder, its command and how long it has held the lock", () => {
    const line = describeHolder([row(process.pid, 1, "pnpm check")], process.pid, 61_400);

    expect(line).toContain(`held for 61 s by process ${process.pid} in `);
    expect(line).toMatch(/: pnpm check\n$/u);
  });

  it("tells a holder above a process from one beside it", () => {
    const processes = [row(1, 0), row(2, 1), row(3, 2), row(4, 1)];

    expect(isAbove(processes, 2, 3)).toBe(true);
    expect(isAbove(processes, 1, 3)).toBe(true);
    expect(isAbove(processes, 4, 3)).toBe(false);
    expect(isAbove(processes, 3, 3)).toBe(false);
  });
});

const node = (script: string) => [process.execPath, "-e", script];

describe("scripts/solo.ts", { timeout: 30_000 }, () => {
  const {
    CI: _ci,
    DM_BENCH_MAX_WORKERS: _workers,
    DM_BENCH_SOLO_LOCK_HELD: _held,
    ...outside
  } = process.env;

  const start = (command: ReadonlyArray<string>, environment: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [solo, ...command], {
      env: { ...outside, DM_BENCH_SOLO_LOCK: lock, ...environment },
      stdio: "pipe",
    });
    children.push(child);
    const output = textOf(child.stdout);
    const ended = once(child, "exit").then(async ([code]: ReadonlyArray<unknown>) => ({
      code,
      output: await output,
    }));
    return { child, ended };
  };
  const holding = node(
    'console.log("runs"); process.stdin.resume(); process.on("SIGTERM", () => process.exit(0));',
  );

  it("runs the command under the lock, two test workers by default, and gives its exit code", async () => {
    const told = node(
      `const { env } = process; console.log(env.DM_BENCH_MAX_WORKERS, env.DM_BENCH_SOLO_LOCK_HELD, require("node:fs").existsSync(env.DM_BENCH_SOLO_LOCK)); process.exitCode = 7;`,
    );

    const { code, output } = await start(told).ended;
    const asked = await start(told, { DM_BENCH_MAX_WORKERS: "4" }).ended;

    expect(output).toBe("2 1 true\n");
    expect(asked.output).toBe("4 1 true\n");
    expect(code).toBe(7);
    expect(existsSync(lock)).toBe(false);
  });

  it("queues behind another run, says who that is, and runs once it has ended", async () => {
    const first = start(holding);
    await once(first.child.stdout, "data");
    const second = start(node('console.log("ran")'));

    const [said]: ReadonlyArray<unknown> = await once(second.child.stderr, "data");
    const holder = holderOf(lock);
    first.child.stdin.end();
    const { code, output } = await second.ended;

    expect(holder).toBe(first.child.pid);
    expect(String(said)).toContain(`by process ${first.child.pid} in `);
    expect(String(said)).toContain("solo.ts");
    expect({ code, output }).toEqual({ code: 0, output: "ran\n" });
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "hands %s on, waits for the command, and gives the lock back",
    async (signal) => {
      const { child, ended } = start(
        node(
          `process.on("${signal}", () => { console.log("told"); process.exit(0); }); console.log("runs"); process.stdin.resume();`,
        ),
      );
      await once(child.stdout, "data");

      child.kill(signal);
      const { code, output } = await ended;

      expect(output).toContain("told");
      expect(code).toBe(signal === "SIGINT" ? 130 : 143);
      expect(existsSync(lock)).toBe(false);
    },
  );

  it("does not wait for a lock held above it, by a wrapper or by itself", async () => {
    const nested = [process.execPath, solo, ...node('console.log("nested")')];
    heldBy(process.pid);

    const belowAWrapper = await start(node('console.log("ran")')).ended;
    rmSync(lock, { recursive: true });
    const belowItself = await start(nested).ended;

    expect(belowAWrapper).toEqual({ code: 0, output: "ran\n" });
    expect(belowItself).toEqual({ code: 0, output: "nested\n" });
  });

  it.each([{ CI: "true" }, { CI: "1" }])("takes no lock with %o", async (environment) => {
    heldBy(1);

    const { code, output } = await start(
      node('console.log(process.env.DM_BENCH_MAX_WORKERS ?? "unset")'),
      environment,
    ).ended;

    expect({ code, output }).toEqual({ code: 0, output: "unset\n" });
    expect(holderOf(lock)).toBe(1);
  });

  it("says when the command does not start, and refuses to run none", async () => {
    const missing = await start(["dm-bench-no-such-command"]).ended;
    const none = await start([]).ended;

    expect(missing.code).toBe(127);
    expect(none.code).toBe(2);
    expect(existsSync(lock)).toBe(false);
  });
});

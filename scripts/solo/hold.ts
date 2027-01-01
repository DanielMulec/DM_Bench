import { env, pid, stderr } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { readProcesses } from "../launch-test/processes.ts";
import { describeHolder, isAbove } from "./holder.ts";
import { acquire, holderOf, release, takenAt, thisMachine } from "./lock.ts";

const lock = env["DM_BENCH_SOLO_LOCK"] ?? "/tmp/dm-bench-check.lock";
const sleepUnless = (millis: number, signal: AbortSignal | undefined) =>
  sleep(millis, undefined, signal === undefined ? {} : { signal });

const holderIsAbove = async (): Promise<boolean> => {
  const holder = holderOf(lock);
  return holder !== undefined && isAbove(await readProcesses(), holder, pid);
};

const report = async () => {
  const heldFor = thisMachine.now() - (takenAt(lock) ?? thisMachine.now());
  stderr.write(describeHolder(await readProcesses(), holderOf(lock), heldFor));
};

/**
 * Holds the lock that every checkout on this Mac shares until this process ends, once no other holds
 * it, and gives the environment for the commands run under it. In CI, and below a process that holds
 * the lock already, it takes none. Throws once `signal` is aborted while it waits.
 */
export const holdSoloLock = async (signal?: AbortSignal): Promise<NodeJS.ProcessEnv> => {
  if (env["CI"] === "true" || env["CI"] === "1") {
    return env;
  }
  if (env["DM_BENCH_SOLO_LOCK_HELD"] !== "1" && !(await holderIsAbove())) {
    await acquire(lock, pid, { ...thisMachine, sleep: sleepUnless, report }, signal);
    process.on("exit", () => release(lock, pid));
  }
  return { DM_BENCH_MAX_WORKERS: "2", ...env, DM_BENCH_SOLO_LOCK_HELD: "1" };
};

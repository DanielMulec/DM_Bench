/**
 * The guard that ends Claude Code's processes once the Host is gone: real processes, a `sleep`
 * standing in for a Claude Code process group and a Node process standing in for the Host.
 */
import { assert, describe, it } from "@effect/vitest";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import { startOrphanGuard } from "./orphan-guard.ts";

// A process in a group of its own that runs until it is signalled, as Claude Code's does.
const sleeper = (): ChildProcess & { readonly pid: number } => {
  const started = spawn("/bin/sleep", ["300"], { detached: true, stdio: "ignore" });
  if (started.pid === undefined) {
    throw new Error("sleep did not start");
  }
  return Object.assign(started, { pid: started.pid });
};

const signalOf = (process: ChildProcess): Promise<NodeJS.Signals | null> =>
  process.exitCode !== null || process.signalCode !== null
    ? Promise.resolve(process.signalCode)
    : new Promise((resolve) => {
        process.once("exit", (_code, signal) => {
          resolve(signal);
        });
      });

const running = (process: ChildProcess) => process.exitCode === null && process.signalCode === null;

describe("the guard of Claude Code's processes", () => {
  it("ends every group it watches once its input ends, as when the Host is gone", async () => {
    const guard = startOrphanGuard();
    const [first, second] = [sleeper(), sleeper()];
    guard.watch(first.pid);
    guard.watch(second.pid);

    guard.end();

    assert.deepStrictEqual(await Promise.all([signalOf(first), signalOf(second)]), [
      "SIGTERM",
      "SIGTERM",
    ]);
  });

  it("leaves a group it was told had ended alone, and ends itself", async () => {
    const guard = startOrphanGuard();
    const [released, watched] = [sleeper(), sleeper()];
    guard.watch(released.pid);
    guard.watch(watched.pid);
    guard.release(released.pid);

    guard.end();
    const signal = await signalOf(watched);
    await once(guard.process, "exit");

    try {
      assert.strictEqual(signal, "SIGTERM");
      assert.isTrue(running(released));
    } finally {
      released.kill("SIGKILL");
    }
  });

  it("ends the groups a Host that was killed told it of", async () => {
    // The Host stands in as a Node process that starts the guard and tells it of the group.
    const watched = sleeper();
    const guardFile = join(import.meta.dirname, "orphan-guard.ts");
    const host = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { startOrphanGuard } from ${JSON.stringify(guardFile)};
         const guard = startOrphanGuard();
         guard.watch(${watched.pid});
         process.stdout.write("watching\\n");
         process.stdin.resume();`,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await once(host.stdout, "data");

    host.kill("SIGKILL");

    assert.strictEqual(await signalOf(watched), "SIGTERM");
  });
});

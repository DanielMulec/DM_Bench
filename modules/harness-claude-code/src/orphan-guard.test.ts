/**
 * The guard that ends Claude Code's processes once the Host is gone: real processes, a `sleep`
 * standing in for a Claude Code process group and a Node process standing in for the Host.
 */
import { afterEach, assert, describe, it } from "@effect/vitest";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { gatedStart, spawnGuarded, startOrphanGuard } from "./orphan-guard.ts";

const markerFolders: Array<string> = [];

afterEach(() => {
  for (const folder of markerFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const markerPath = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "dm-bench-gate-test-"));
  markerFolders.push(folder);
  return join(folder, "ran");
};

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

const outputOf = (process: ChildProcess): Promise<string> =>
  new Promise((resolve) => {
    let output = "";
    process.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    process.once("exit", () => {
      resolve(output);
    });
  });

describe("the guard of Claude Code's processes", () => {
  it("starts a guarded command once its gate is open, and the command reads its input from after the gate", async () => {
    const started = spawnGuarded("/bin/cat", [], {});
    const output = outputOf(started);

    started.stdin.end('{"type":"user"}\n');

    assert.strictEqual(await output, '{"type":"user"}\n');
  });

  it("runs nothing of a command whose gate never opens, as when the Host is killed before it opened it", async () => {
    const marker = markerPath();
    const gated = spawn("/bin/sh", ["-c", gatedStart, "sh", "/usr/bin/touch", marker], {
      stdio: ["ignore", "ignore", "ignore", "pipe"],
    });

    gated.stdio[3]?.destroy();
    await signalOf(gated);

    assert.deepStrictEqual([gated.exitCode, existsSync(marker)], [1, false]);
  });

  it("starts no command whose group a guard that is gone cannot answer for", async () => {
    const marker = markerPath();
    const guard = startOrphanGuard();
    guard.end();
    await signalOf(guard.process);

    const started = spawnGuarded("/usr/bin/touch", [marker], {}, guard);
    await signalOf(started);

    assert.deepStrictEqual([guard.runs(), started.exitCode, existsSync(marker)], [false, 1, false]);
  });

  it("ends every group it watches once its input ends, as when the Host is gone", async () => {
    const guard = startOrphanGuard();
    const [first, second] = [sleeper(), sleeper()];
    const answered = await Promise.all([guard.watch(first.pid), guard.watch(second.pid)]);

    guard.end();

    assert.deepStrictEqual(answered, [true, true]);
    assert.deepStrictEqual(await Promise.all([signalOf(first), signalOf(second)]), [
      "SIGKILL",
      "SIGKILL",
    ]);
  });

  it("leaves a group it was told had ended alone, and ends itself", async () => {
    const guard = startOrphanGuard();
    const [released, watched] = [sleeper(), sleeper()];
    await Promise.all([guard.watch(released.pid), guard.watch(watched.pid)]);
    guard.release(released.pid);

    guard.end();
    const signal = await signalOf(watched);
    await signalOf(guard.process);

    try {
      assert.strictEqual(signal, "SIGKILL");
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
         process.stdin.resume();
         const guard = startOrphanGuard();
         await guard.watch(${watched.pid});
         process.stdout.write("watching\\n");`,
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await once(host.stdout, "data");

    host.kill("SIGKILL");

    assert.strictEqual(await signalOf(watched), "SIGKILL");
  });
});

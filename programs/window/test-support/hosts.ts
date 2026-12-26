/**
 * The real Hosts that the Window's journeys run against: the Host program as a process of
 * its own, on a throwaway Data Folder that this file made, and a free port. The browser
 * tests start and stop them through Vitest's browser commands, which run here, in Node.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RunningHost {
  readonly url: string;
  readonly access: string;
  readonly dataFolder: string;
}

const hostProgram = join(import.meta.dirname, "../../host/src/main.ts");
// Every Host process from its start, so that none is left behind, also one that never
// reported its address.
const started = new Set<ChildProcess>();
const byUrl = new Map<string, ChildProcess>();
// The Data Folders this file made; no other folder is used or removed.
const throwaway = new Set<string>();

// A test run that ends without stopping its Hosts ends them with it.
process.once("exit", () => {
  for (const child of started) {
    child.kill("SIGKILL");
  }
});

const untilExit = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
  });

const stop = async (child: ChildProcess) => {
  child.kill("SIGTERM");
  await untilExit(child);
  started.delete(child);
};

// Starts the Host program and waits for the address it reports.
const launch = (dataFolder: string, access: string) =>
  new Promise<RunningHost>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [hostProgram, "--port", "0", "--data-folder", dataFolder],
      {
        env: { PATH: process.env["PATH"] ?? "", DM_BENCH_HOST_ACCESS: access },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    started.add(child);
    let output = "";
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const url = /ws:\/\/\S+/u.exec(output)?.[0];
      if (url !== undefined) {
        byUrl.set(url, child);
        resolve({ url, access, dataFolder });
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => {
      started.delete(child);
      reject(new Error(`The Host exited with ${code}: ${output}`));
    });
    child.once("error", reject);
  });

/** Starts a Host on a new throwaway Data Folder, or again on one this file made. */
export const startHost = async (dataFolder?: string): Promise<RunningHost> => {
  if (dataFolder !== undefined && !throwaway.has(dataFolder)) {
    throw new Error(`${dataFolder} is no throwaway Data Folder of these tests.`);
  }
  const folder = dataFolder ?? (await mkdtemp(join(tmpdir(), "dm-bench-window-test-")));
  throwaway.add(folder);
  return launch(folder, randomBytes(24).toString("base64url"));
};

/** Tells a Host to stop and waits until its process has ended. */
export const stopHost = async (url: string): Promise<void> => {
  const child = byUrl.get(url);
  byUrl.delete(url);
  if (child !== undefined) {
    await stop(child);
  }
};

/** Stops every Host this file started and removes the Data Folders it made. */
export const endHosts = async (): Promise<void> => {
  byUrl.clear();
  await Promise.all([...started].map(stop));
  await Promise.all([...throwaway].map((folder) => rm(folder, { recursive: true, force: true })));
  throwaway.clear();
};

/** The browser commands of the Window's journeys. */
export const hostCommands = {
  startHost: (_context: unknown, dataFolder?: string) => startHost(dataFolder),
  stopHost: (_context: unknown, url: string) => stopHost(url),
  endHosts: () => endHosts(),
};

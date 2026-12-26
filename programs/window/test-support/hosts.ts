/**
 * The real Hosts that the Window's journeys run against: the Host program as a process of
 * its own, on a throwaway Data Folder and a free port. The browser tests start and stop
 * them through Vitest's browser commands, which run here, in Node.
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
const running = new Map<string, ChildProcess>();
const throwaway = new Set<string>();

// A test run that ends without stopping its Hosts ends them with it.
process.once("exit", () => {
  for (const child of running.values()) {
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
    let output = "";
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const url = /ws:\/\/\S+/u.exec(output)?.[0];
      if (url !== undefined) {
        running.set(url, child);
        resolve({ url, access, dataFolder });
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`The Host exited with ${code}: ${output}`)));
    child.once("error", reject);
  });

/** Starts a Host on a new throwaway Data Folder, or again on the Data Folder named. */
export const startHost = async (dataFolder?: string): Promise<RunningHost> => {
  const folder = dataFolder ?? (await mkdtemp(join(tmpdir(), "dm-bench-window-test-")));
  throwaway.add(folder);
  return launch(folder, randomBytes(24).toString("base64url"));
};

/** Tells a Host to stop and waits until its process has ended. */
export const stopHost = async (url: string): Promise<void> => {
  const child = running.get(url);
  running.delete(url);
  if (child !== undefined) {
    child.kill("SIGTERM");
    await untilExit(child);
  }
};

/** Stops every Host still running and removes their Data Folders. */
export const endHosts = async (): Promise<void> => {
  await Promise.all([...running.keys()].map(stopHost));
  await Promise.all([...throwaway].map((folder) => rm(folder, { recursive: true, force: true })));
  throwaway.clear();
};

/** The browser commands of the Window's journeys. */
export const hostCommands = {
  startHost: (_context: unknown, dataFolder?: string) => startHost(dataFolder),
  stopHost: (_context: unknown, url: string) => stopHost(url),
  endHosts: () => endHosts(),
};

/**
 * The real Hosts that the Window's journeys run against, as the connection's tests start
 * them: in this process, on a throwaway Data Folder that this file made, a free port and a
 * clock of their own that only a journey moves. Their Harness plays a recording, or is not
 * there. The browser tests start, move and stop them through Vitest's browser commands,
 * which run here, in Node.
 */
import { startHost as startCoreHost } from "@dm-bench/core/host";
import {
  plainTextAnswer,
  recordedMessage,
  recordedMessages,
  replayingHostModules,
} from "@dm-bench/host-program/test-modules";
import { Exit, ManagedRuntime, Redacted, Scope } from "effect";
import { TestClock } from "effect/testing";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RunningHost {
  readonly url: string;
  readonly access: string;
  readonly dataFolder: string;
  readonly port: number;
}

export interface HostOptions {
  /** The Data Folder of an earlier Host of these tests; a new one when not named. */
  readonly dataFolder?: string;
  /** The recording the Harness plays, or null for a Host without a Harness Adapter. */
  readonly recording?: string | null;
  /** The port, as an earlier Host had it, so that its Clients find this one; a free one when not named. */
  readonly port?: number;
  /** The Window's access, as an earlier Host had it; a new one when not named. */
  readonly access?: string;
}

interface Started {
  readonly runtime: ManagedRuntime.ManagedRuntime<TestClock.TestClock, never>;
  readonly scope: Scope.Closeable;
}

const running = new Map<string, Started>();
// The Data Folders this file made; no other folder is used or removed.
const throwaway = new Set<string>();

/** Starts a Host on a new throwaway Data Folder, or again on one this file made. */
export const startHost = async (options: HostOptions = {}): Promise<RunningHost> => {
  if (options.dataFolder !== undefined && !throwaway.has(options.dataFolder)) {
    throw new Error(`${options.dataFolder} is no throwaway Data Folder of these tests.`);
  }
  const dataFolder = options.dataFolder ?? (await mkdtemp(join(tmpdir(), "dm-bench-window-test-")));
  throwaway.add(dataFolder);
  const access = options.access ?? randomBytes(24).toString("base64url");
  const recording = options.recording === undefined ? plainTextAnswer : options.recording;
  const started: Started = {
    runtime: ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" })),
    scope: Scope.makeUnsafe(),
  };
  try {
    const host = await started.runtime.runPromise(
      startCoreHost({
        dataFolder,
        port: options.port ?? 0,
        access: Redacted.make(access),
        modules: recording === null ? [] : replayingHostModules(recording),
      }).pipe(Scope.provide(started.scope)),
    );
    running.set(host.url, started);
    return { url: host.url, access, dataFolder, port: host.port };
  } catch (error) {
    await stop(started);
    throw error;
  }
};

/** Moves a Host's clock on, running everything that was due by then. */
export const advanceClock = async (url: string, millis: number): Promise<void> => {
  await running.get(url)?.runtime.runPromise(TestClock.adjust(millis));
};

const stop = async ({ runtime, scope }: Started) => {
  try {
    await runtime.runPromise(Scope.close(scope, Exit.void));
  } finally {
    await runtime.dispose();
  }
};

/** Tells a Host to stop and waits until it has stopped. */
export const stopHost = async (url: string): Promise<void> => {
  const started = running.get(url);
  running.delete(url);
  if (started !== undefined) {
    await stop(started);
  }
};

/** Stops every Host this file started and removes the Data Folders it made. */
export const endHosts = async (): Promise<void> => {
  const all = [...running.values()];
  running.clear();
  await Promise.all(all.map(stop));
  await Promise.all([...throwaway].map((folder) => rm(folder, { recursive: true, force: true })));
  throwaway.clear();
};

/** The browser commands of the Window's journeys. */
export const hostCommands = {
  startHost: (_context: unknown, options?: HostOptions) => startHost(options),
  advanceClock: (_context: unknown, url: string, millis: number) => advanceClock(url, millis),
  stopHost: (_context: unknown, url: string) => stopHost(url),
  endHosts: () => endHosts(),
  recordedMessage: (_context: unknown, recording?: string) =>
    recordedMessage(recording ?? plainTextAnswer),
  recordedMessages: (_context: unknown, recording?: string) =>
    recordedMessages(recording ?? plainTextAnswer),
};

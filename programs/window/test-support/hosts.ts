/**
 * The real Hosts that the Window's journeys run against, as the connection's tests start
 * them: in this process, on a throwaway Data Folder that this file made, a free port and a
 * clock of their own that only a journey moves. Their Harness plays a recording, is missing
 * from the computer, or no Harness Adapter is there. The browser tests start, move and stop them through Vitest's browser commands,
 * which run here, in Node.
 */
import { databaseFileName, startHost as startCoreHost } from "@dm-bench/core/host";
import {
  missingHarnessModules,
  plainTextAnswer,
  recordedImages,
  recordedMessage,
  recordedMessages,
  recordedSettings,
  replayingHostModules,
  replayingHostModulesWithoutCapabilities,
} from "@dm-bench/host-program/test-modules";
import type { UsersOwnCommand } from "@dm-bench/host-program/test-modules";
import { Exit, ManagedRuntime, Redacted, Scope } from "effect";
import { TestClock } from "effect/testing";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { endRepositories, repositoryCommands } from "./repositories.ts";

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
  /** Whether the Harness is not installed, in place of playing a recording. */
  readonly harnessMissing?: boolean;
  /** Whether the Harness Adapter declares no Capability, as one that takes no message while a Turn runs. */
  readonly withoutCapabilities?: boolean;
  /**
   * The commands of the user's own, each by its name or by its name and description, that the
   * Harness lists beside the recorded ones where it is asked without a message; none when not
   * named.
   */
  readonly usersOwnCommands?: ReadonlyArray<UsersOwnCommand>;
  /** The port, as an earlier Host had it, so that its Clients find this one; a free one when not named. */
  readonly port?: number;
  /** The Window's access, as an earlier Host had it; a new one when not named. */
  readonly access?: string;
  /** Where the Host's clock stands at its start, in milliseconds since 1970; 0 when not named. */
  readonly clockAt?: number;
}

interface Started {
  readonly dataFolder: string;
  readonly runtime: ManagedRuntime.ManagedRuntime<TestClock.TestClock, never>;
  readonly scope: Scope.Closeable;
}

const running = new Map<string, Started>();
// The Data Folders this file made; no other folder is used or removed.
const throwaway = new Set<string>();

// Refuses a Data Folder that this file did not make.
const refuseOtherFolder = (dataFolder: string): void => {
  if (!throwaway.has(dataFolder)) {
    throw new Error(`${dataFolder} is no throwaway Data Folder of these tests.`);
  }
};

/** Starts a Host on a new throwaway Data Folder, or again on one this file made. */
const startHost = async (options: HostOptions = {}): Promise<RunningHost> => {
  if (options.dataFolder !== undefined) {
    refuseOtherFolder(options.dataFolder);
  }
  const dataFolder = options.dataFolder ?? (await mkdtemp(join(tmpdir(), "dm-bench-window-test-")));
  throwaway.add(dataFolder);
  const access = options.access ?? randomBytes(24).toString("base64url");
  const recording = options.recording === undefined ? plainTextAnswer : options.recording;
  const started: Started = {
    dataFolder,
    runtime: ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" })),
    scope: Scope.makeUnsafe(),
  };
  try {
    await started.runtime.runPromise(TestClock.setTime(options.clockAt ?? 0));
    const host = await started.runtime.runPromise(
      startCoreHost({
        dataFolder,
        port: options.port ?? 0,
        access: Redacted.make(access),
        modules:
          options.harnessMissing === true
            ? missingHarnessModules()
            : recording === null
              ? []
              : options.withoutCapabilities === true
                ? replayingHostModulesWithoutCapabilities(recording)
                : replayingHostModules(recording, options.usersOwnCommands),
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
const advanceClock = async (url: string, millis: number): Promise<void> => {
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
const stopHost = async (url: string): Promise<void> => {
  const started = running.get(url);
  running.delete(url);
  if (started !== undefined) {
    await stop(started);
  }
};

/**
 * Stops every Host this file started and removes the Data Folders it made, and the
 * repositories of the journeys.
 */
const endHosts = async (): Promise<void> => {
  const all = [...running.values()];
  running.clear();
  await Promise.all(all.map(stop));
  await Promise.all([...throwaway].map((folder) => rm(folder, { recursive: true, force: true })));
  throwaway.clear();
  endRepositories();
};

/**
 * Saves a Session Item of a kind no DM Bench of this build knows into a Session, at its end,
 * as a newer DM Bench would save one, while no Host runs on that Data Folder.
 */
const saveItemOfUnknownKind = (dataFolder: string, sessionId: string): void => {
  refuseOtherFolder(dataFolder);
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    db.prepare(
      `INSERT INTO session_items (session_id, id, raw_id, kind, turn_id, closing, position, content)
       VALUES (?, 'an-item-of-a-later-kind', NULL, 'Widget', NULL, 'completed',
         (SELECT MAX(position) + 1 FROM session_items WHERE session_id = ?), ?)`,
    ).run(sessionId, sessionId, JSON.stringify({ _tag: "Widget", shape: "round" }));
  } finally {
    db.close();
  }
};

/**
 * Closes every Background Task of a Session as `closing`, with that line of the Harness's at its
 * end, and with `forgetOpeners` has every Turn the Harness started name no task, as a Harness
 * that does not say what reported back, while no Host runs on that Data Folder: for a shot of
 * each such state.
 */
const settleBackgroundTasks = (
  dataFolder: string,
  sessionId: string,
  closing: "failed" | "interrupted",
  endLine: string,
  forgetOpeners: boolean,
): void => {
  refuseOtherFolder(dataFolder);
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    db.prepare(
      `UPDATE session_items SET closing = ?, content = json_set(content, '$.endLine', ?)
       WHERE session_id = ? AND kind = 'BackgroundTask'`,
    ).run(closing, endLine, sessionId);
    if (forgetOpeners) {
      db.prepare(
        `UPDATE turns SET harness_started = json_object('task', NULL)
         WHERE session_id = ? AND harness_started IS NOT NULL`,
      ).run(sessionId);
    }
  } finally {
    db.close();
  }
};

/**
 * Copies a Data Folder of these tests, while no Host runs on it, into a new throwaway one
 * whose Host has another id: the one named, or a new one. A Host started on the copy holds
 * the same Projects and Sessions under that id. Answers the copy's folder and its Host's id.
 */
const copyDataFolder = async (
  dataFolder: string,
  hostId?: string,
): Promise<{ readonly dataFolder: string; readonly hostId: string }> => {
  refuseOtherFolder(dataFolder);
  if ([...running.values()].some((started) => started.dataFolder === dataFolder)) {
    throw new Error(`A Host still runs on ${dataFolder}.`);
  }
  const copy = await mkdtemp(join(tmpdir(), "dm-bench-window-test-"));
  throwaway.add(copy);
  await cp(dataFolder, copy, { recursive: true });
  const id = hostId ?? randomUUID();
  const db = new DatabaseSync(join(copy, databaseFileName));
  try {
    db.prepare("UPDATE host SET id = ?").run(id);
  } finally {
    db.close();
  }
  return { dataFolder: copy, hostId: id };
};

/**
 * Puts other bytes into the file of an image the Host stored, as a picture larger than any a
 * recording holds, for a shot of how the page draws one; the Host keeps its listing.
 */
const replaceStoredImage = async (dataFolder: string, id: string, base64: string) => {
  refuseOtherFolder(dataFolder);
  if (!/^[0-9a-f-]{36}$/u.test(id)) {
    throw new Error(`${id} is no id of a stored image.`);
  }
  await writeFile(join(dataFolder, "files", id), Buffer.from(base64, "base64"));
};

/** Removes the file of an image the Host stored, as a Data Folder that lost it; the Host keeps its listing. */
const removeStoredImage = async (dataFolder: string, id: string) => {
  refuseOtherFolder(dataFolder);
  if (!/^[0-9a-f-]{36}$/u.test(id)) {
    throw new Error(`${id} is no id of a stored image.`);
  }
  await rm(join(dataFolder, "files", id));
};

/** The browser commands of the Window's journeys. */
export const hostCommands = {
  ...repositoryCommands,
  startHost: (_context: unknown, options?: HostOptions) => startHost(options),
  advanceClock: (_context: unknown, url: string, millis: number) => advanceClock(url, millis),
  stopHost: (_context: unknown, url: string) => stopHost(url),
  endHosts: () => endHosts(),
  recordedMessage: (_context: unknown, recording?: string) =>
    recordedMessage(recording ?? plainTextAnswer),
  recordedMessages: (_context: unknown, recording?: string) =>
    recordedMessages(recording ?? plainTextAnswer),
  recordedSettings: (_context: unknown, recording?: string) =>
    recordedSettings(recording ?? plainTextAnswer),
  recordedImages: (_context: unknown, recording: string) => recordedImages(recording),
  saveItemOfUnknownKind: (_context: unknown, dataFolder: string, sessionId: string) =>
    saveItemOfUnknownKind(dataFolder, sessionId),
  settleBackgroundTasks: (
    _context: unknown,
    dataFolder: string,
    sessionId: string,
    closing: "failed" | "interrupted",
    endLine: string,
    forgetOpeners: boolean,
  ) => settleBackgroundTasks(dataFolder, sessionId, closing, endLine, forgetOpeners),
  copyDataFolder: (_context: unknown, dataFolder: string, hostId?: string) =>
    copyDataFolder(dataFolder, hostId),
  replaceStoredImage: (_context: unknown, dataFolder: string, id: string, base64: string) =>
    replaceStoredImage(dataFolder, id, base64),
  removeStoredImage: (_context: unknown, dataFolder: string, id: string) =>
    removeStoredImage(dataFolder, id),
};

import { databaseFileName, startHost as startCoreHost } from "@dm-bench/core/host";
import type { RunningHost as CoreHost } from "@dm-bench/core/host";
import {
  hostModulesConfirmingNoAnswer,
  hostModulesTakingNoAnswer,
  missingHarnessModules,
  plainTextAnswer,
  recordedImages,
  recordedMessage,
  recordedMessages,
  recordedSettings,
  replayingHostModules,
  replayingHostModulesWithoutCapabilities,
  stoppingHostModules,
} from "@dm-bench/host-program/test-modules";
import type { UsersOwnCommand } from "@dm-bench/host-program/test-modules";
import {
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  ManagedRuntime,
  Redacted,
  Schema,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { cp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

import { endRepositories, repositoryCommands } from "./repositories.ts";
import type { TestPage } from "./test-page.ts";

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
  /** Whether the Harness Adapter declares no Capability, as if it took no message into a Turn. */
  readonly withoutCapabilities?: boolean;
  /** Whether the Harness stops by itself after each Turn, reading no message sent into one. */
  readonly harnessStops?: boolean;
  /** Whether the Harness gives each Harness Request up as its answer comes. */
  readonly takesNoAnswer?: boolean;
  /** Whether the Harness takes each answer to a Harness Request without a word that it did. */
  readonly confirmsNoAnswer?: boolean;
  /**
   * The commands of the user's own that the Harness lists beside the recorded ones where it is
   * asked without a message; none when not named.
   */
  readonly usersOwnCommands?: ReadonlyArray<UsersOwnCommand>;
  /** The recording whose start-up answer the Harness gives; the played one's when not named. */
  readonly startUpFrom?: string;
  /** The port of an earlier Host, so that its Clients find this one; a free one when not named. */
  readonly port?: number;
  /** The Window's access, as an earlier Host had it; a new one when not named. */
  readonly access?: string;
  /** Where the Host's clock stands at its start, in milliseconds since 1970; 0 when not named. */
  readonly clockAt?: number;
}

interface Started {
  readonly startedBy: string;
  readonly dataFolder: string;
  /** The messages the Harness of a played recording read from the Host, as JSON. */
  readonly read: Array<string>;
  readonly usersOwnCommands: Array<UsersOwnCommand>;
  readonly runtime: ManagedRuntime.ManagedRuntime<TestClock.TestClock, never>;
  readonly scope: Scope.Closeable;
  readonly starting: Fiber.Fiber<CoreHost, unknown>;
  stopped: Promise<void> | undefined;
}

const modulesOf = (
  options: HostOptions,
  read: Array<string>,
  usersOwnCommands: ReadonlyArray<UsersOwnCommand>,
) => {
  const recording = options.recording === undefined ? plainTextAnswer : options.recording;
  if (options.harnessMissing === true) {
    return missingHarnessModules();
  }
  if (recording === null) {
    return [];
  }
  if (options.withoutCapabilities === true) {
    return replayingHostModulesWithoutCapabilities(recording);
  }
  if (options.takesNoAnswer === true) {
    return hostModulesTakingNoAnswer(recording);
  }
  if (options.confirmsNoAnswer === true) {
    return hostModulesConfirmingNoAnswer(recording);
  }
  return options.harnessStops === true
    ? stoppingHostModules(recording)
    : replayingHostModules(recording, usersOwnCommands, options.startUpFrom, read);
};

const startingOrRunning = new Set<Started>();
const running = new Map<string, Started>();
const throwaway = new Map<string, string>();

const newDataFolder = (sessionId: string): string => {
  const folder = mkdtempSync(join(tmpdir(), "dm-bench-window-test-"));
  throwaway.set(folder, sessionId);
  return folder;
};

const refuseOtherFolder = ({ sessionId }: TestPage, dataFolder: string): void => {
  if (throwaway.get(dataFolder) !== sessionId) {
    throw new Error(`${dataFolder} is no throwaway Data Folder of this page's tests.`);
  }
};

const shownLogLines = 60;

const logs = new Map<string, Array<string>>();

const logOf = (sessionId: string): Array<string> => {
  const log = logs.get(sessionId) ?? [];
  logs.set(sessionId, log);
  return log;
};

const loggingInto = (log: Array<string>) =>
  Logger.layer([
    Logger.map(Logger.formatSimple, (line) => {
      log.push(line);
      log.splice(0, log.length - shownLogLines);
    }),
  ]);

const hostLog = ({ sessionId }: TestPage): string => (logs.get(sessionId) ?? []).join("\n");

const startHost = async (page: TestPage, options: HostOptions = {}): Promise<RunningHost> => {
  const { sessionId } = page;
  if (options.dataFolder !== undefined) {
    refuseOtherFolder(page, options.dataFolder);
  }
  const dataFolder = options.dataFolder ?? newDataFolder(sessionId);
  const access = options.access ?? randomBytes(24).toString("base64url");
  const read: Array<string> = [];
  const usersOwnCommands = [...(options.usersOwnCommands ?? [])];
  const scope = Scope.makeUnsafe();
  const runtime = ManagedRuntime.make(
    Layer.merge(TestClock.layer({ warningDelay: "1 hour" }), loggingInto(logOf(sessionId))),
  );
  const starting = runtime.runFork(
    Effect.andThen(
      TestClock.setTime(options.clockAt ?? 0),
      startCoreHost({
        dataFolder,
        port: options.port ?? 0,
        access: Redacted.make(access),
        modules: modulesOf(options, read, usersOwnCommands),
      }),
    ).pipe(Scope.provide(scope)),
  );
  const started: Started = {
    startedBy: sessionId,
    dataFolder,
    read,
    usersOwnCommands,
    runtime,
    scope,
    starting,
    stopped: undefined,
  };
  startingOrRunning.add(started);
  try {
    const host = await Effect.runPromise(Fiber.join(starting));
    if (started.stopped !== undefined) {
      throw new Error("The Host was stopped as it started.");
    }
    running.set(host.url, started);
    return { url: host.url, access, dataFolder, port: host.port };
  } catch (error) {
    await stop(started);
    throw error;
  }
};

const advanceClock = async (url: string, millis: number): Promise<void> => {
  await running.get(url)?.runtime.runPromise(TestClock.adjust(millis));
};

const stopNow = async (started: Started): Promise<void> => {
  const { runtime, scope, starting } = started;
  try {
    await Effect.runPromise(Fiber.interrupt(starting));
    await runtime.runPromise(Scope.close(scope, Exit.void));
  } finally {
    await runtime.dispose();
    startingOrRunning.delete(started);
  }
};

const stop = (started: Started): Promise<void> => {
  started.stopped ??= stopNow(started);
  return started.stopped;
};

const stopHost = async (url: string): Promise<void> => {
  const started = running.get(url);
  running.delete(url);
  if (started !== undefined) {
    await stop(started);
  }
};

const stopHostMovingClock = async (url: string): Promise<void> => {
  const started = running.get(url);
  if (started !== undefined) {
    await started.runtime.runPromise(
      Effect.gen(function* () {
        const stopping = yield* Effect.forkChild(Scope.close(started.scope, Exit.void));
        while (stopping.pollUnsafe() === undefined) {
          yield* TestClock.adjust("100 millis");
        }
      }),
    );
  }
  await stopHost(url);
};

const endHosts = async ({ sessionId }: TestPage): Promise<void> => {
  for (const [url, { startedBy }] of running) {
    if (startedBy === sessionId) {
      running.delete(url);
    }
  }
  const own = [...startingOrRunning].filter(({ startedBy }) => startedBy === sessionId);
  await Promise.all(own.map(stop));
  const folders = [...throwaway].flatMap(([folder, madeBy]) =>
    madeBy === sessionId ? [folder] : [],
  );
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
  for (const folder of folders) {
    throwaway.delete(folder);
  }
  endRepositories(sessionId);
};

const refuseOtherOrRunningFolder = (page: TestPage, dataFolder: string): void => {
  refuseOtherFolder(page, dataFolder);
  if ([...startingOrRunning].some((host) => host.dataFolder === dataFolder)) {
    throw new Error(`A Host still runs on ${dataFolder}.`);
  }
};

const saveItemOfUnknownKind = (page: TestPage, dataFolder: string, sessionId: string): void => {
  refuseOtherOrRunningFolder(page, dataFolder);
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

export interface LeftAtTheHandOver {
  readonly openTurns: ReadonlyArray<string>;
  readonly messageClosing: string | null;
  readonly firstMark: boolean;
  readonly secondMark: boolean;
}

const LeftRow = Schema.Struct({
  closing: Schema.NullOr(Schema.String),
  handing_at: Schema.NullOr(Schema.Int),
  confirmed_at: Schema.NullOr(Schema.Int),
});

const leaveAsKilledAtTheHandOver = (
  page: TestPage,
  dataFolder: string,
  message: string,
  marked: boolean,
): LeftAtTheHandOver => {
  refuseOtherOrRunningFolder(page, dataFolder);
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  const changeOne = (what: string, statement: string, ...values: ReadonlyArray<SQLInputValue>) => {
    const { changes } = db.prepare(statement).run(...values);
    if (changes !== 1) {
      throw new Error(`${changes} rows of ${what} were changed for the message "${message}".`);
    }
  };
  try {
    changeOne(
      "the Turn",
      `UPDATE turns SET ended_at = NULL, end_reason = NULL, end_message = NULL
       WHERE id = (SELECT turn_id FROM session_items WHERE id = ?)`,
      message,
    );
    db.prepare(
      `DELETE FROM session_items WHERE kind <> 'UserMessage'
         AND turn_id = (SELECT turn_id FROM session_items WHERE id = ?)`,
    ).run(message);
    changeOne(
      "the message",
      "UPDATE session_items SET closing = NULL, raw_id = NULL WHERE id = ?",
      message,
    );
    changeOne(
      "the marks",
      "UPDATE message_hand_overs SET handing_at = ?, confirmed_at = NULL WHERE item_id = ?",
      marked ? 0 : null,
      message,
    );
    const left = Schema.decodeUnknownSync(LeftRow)(
      db
        .prepare(
          `SELECT i.closing, h.handing_at, h.confirmed_at FROM session_items i
             JOIN message_hand_overs h ON h.session_id = i.session_id AND h.item_id = i.id
           WHERE i.id = ?`,
        )
        .get(message),
    );
    return {
      openTurns: db
        .prepare("SELECT id FROM turns WHERE end_reason IS NULL")
        .all()
        .map(({ id }) => String(id)),
      messageClosing: left.closing,
      firstMark: left.handing_at !== null,
      secondMark: left.confirmed_at !== null,
    };
  } finally {
    db.close();
  }
};

const settleBackgroundTasks = (
  page: TestPage,
  dataFolder: string,
  sessionId: string,
  closing: "failed" | "interrupted",
  endLine: string,
  forgetOpeners: boolean,
): void => {
  refuseOtherOrRunningFolder(page, dataFolder);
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

const copyDataFolder = async (
  page: TestPage,
  dataFolder: string,
  hostId?: string,
): Promise<{ readonly dataFolder: string; readonly hostId: string }> => {
  refuseOtherOrRunningFolder(page, dataFolder);
  const copy = newDataFolder(page.sessionId);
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

const replaceStoredImage = async (
  page: TestPage,
  dataFolder: string,
  id: string,
  base64: string,
) => {
  refuseOtherFolder(page, dataFolder);
  if (!/^[0-9a-f-]{36}$/u.test(id)) {
    throw new Error(`${id} is no id of a stored image.`);
  }
  await writeFile(join(dataFolder, "files", id), Buffer.from(base64, "base64"));
};

const removeStoredImage = async (page: TestPage, dataFolder: string, id: string) => {
  refuseOtherFolder(page, dataFolder);
  if (!/^[0-9a-f-]{36}$/u.test(id)) {
    throw new Error(`${id} is no id of a stored image.`);
  }
  await rm(join(dataFolder, "files", id));
};

/** The Vitest browser commands of the Window's journeys, which run in Node. */
export const hostCommands = {
  ...repositoryCommands,
  startHost: (page: TestPage, options?: HostOptions) => startHost(page, options),
  advanceClock: (_context: unknown, url: string, millis: number) => advanceClock(url, millis),
  stopHost: (_context: unknown, url: string) => stopHost(url),
  /** As `stopHost`, for a recording in which Claude Code answers the stop, which takes it time. */
  stopHostMovingClock: (_context: unknown, url: string) => stopHostMovingClock(url),
  readByTheHarness: (_context: unknown, url: string, message: string) =>
    running.get(url)?.read.includes(JSON.stringify(message)) ?? false,
  /** Adds a command of the user's own, which the Harness lists when it is asked the next time. */
  addUsersOwnCommand: (_context: unknown, url: string, command: string) => {
    running.get(url)?.usersOwnCommands.push(command);
  },
  endHosts: (page: TestPage) => endHosts(page),
  /** The last lines the page's Hosts logged since `forgetHostLog`, also those of ended ones. */
  hostLog: (page: TestPage) => hostLog(page),
  forgetHostLog: ({ sessionId }: TestPage) => {
    logs.delete(sessionId);
  },
  recordedMessage: (_context: unknown, recording?: string) =>
    recordedMessage(recording ?? plainTextAnswer),
  recordedMessages: (_context: unknown, recording?: string) =>
    recordedMessages(recording ?? plainTextAnswer),
  recordedSettings: (_context: unknown, recording?: string) =>
    recordedSettings(recording ?? plainTextAnswer),
  recordedImages: (_context: unknown, recording: string) => recordedImages(recording),
  saveItemOfUnknownKind: (page: TestPage, dataFolder: string, sessionId: string) =>
    saveItemOfUnknownKind(page, dataFolder, sessionId),
  leaveAsKilledAtTheHandOver: (
    page: TestPage,
    dataFolder: string,
    message: string,
    marked: boolean,
  ) => leaveAsKilledAtTheHandOver(page, dataFolder, message, marked),
  settleBackgroundTasks: (
    page: TestPage,
    dataFolder: string,
    sessionId: string,
    closing: "failed" | "interrupted",
    endLine: string,
    forgetOpeners: boolean,
  ) => settleBackgroundTasks(page, dataFolder, sessionId, closing, endLine, forgetOpeners),
  copyDataFolder: (page: TestPage, dataFolder: string, hostId?: string) =>
    copyDataFolder(page, dataFolder, hostId),
  replaceStoredImage: (page: TestPage, dataFolder: string, id: string, base64: string) =>
    replaceStoredImage(page, dataFolder, id, base64),
  removeStoredImage: (page: TestPage, dataFolder: string, id: string) =>
    removeStoredImage(page, dataFolder, id),
};

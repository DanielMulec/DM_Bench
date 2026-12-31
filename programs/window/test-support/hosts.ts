import { databaseFileName, startHost as startCoreHost } from "@dm-bench/core/host";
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
import { Effect, Exit, Layer, Logger, ManagedRuntime, Redacted, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import { randomBytes, randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  readonly runtime: ManagedRuntime.ManagedRuntime<TestClock.TestClock, never>;
  readonly scope: Scope.Closeable;
}

const modulesOf = (options: HostOptions, read: Array<string>) => {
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
    : replayingHostModules(recording, options.usersOwnCommands, options.startUpFrom, read);
};

const running = new Map<string, Started>();
const throwaway = new Map<string, string>();
const hostsOnFolder = new Map<string, number>();

const refuseOtherFolder = (dataFolder: string): void => {
  if (!throwaway.has(dataFolder)) {
    throw new Error(`${dataFolder} is no throwaway Data Folder of these tests.`);
  }
};

interface TestLog {
  readonly lines: Array<string>;
  over: boolean;
}

const logs = new Map<string, TestLog>();

const logOfTheTest = (sessionId: string): TestLog => {
  const last = logs.get(sessionId);
  if (last !== undefined && !last.over) {
    return last;
  }
  const log: TestLog = { lines: [], over: false };
  logs.set(sessionId, log);
  return log;
};

const endLog = (sessionId: string): void => {
  const log = logs.get(sessionId);
  if (log === undefined || log.over) {
    logs.delete(sessionId);
    return;
  }
  log.over = true;
};

const loggingInto = ({ lines }: TestLog) =>
  Logger.layer([
    Logger.map(Logger.formatSimple, (line) => {
      lines.push(line);
    }),
  ]);

const shownLogLines = 60;

const hostLog = ({ sessionId }: TestPage): string =>
  (logs.get(sessionId)?.lines ?? []).slice(-shownLogLines).join("\n");

const startHost = async (
  { sessionId }: TestPage,
  options: HostOptions = {},
): Promise<RunningHost> => {
  if (options.dataFolder !== undefined) {
    refuseOtherFolder(options.dataFolder);
  }
  const dataFolder = options.dataFolder ?? (await mkdtemp(join(tmpdir(), "dm-bench-window-test-")));
  throwaway.set(dataFolder, sessionId);
  hostsOnFolder.set(dataFolder, (hostsOnFolder.get(dataFolder) ?? 0) + 1);
  const access = options.access ?? randomBytes(24).toString("base64url");
  const started: Started = {
    startedBy: sessionId,
    dataFolder,
    read: [],
    runtime: ManagedRuntime.make(
      Layer.merge(
        TestClock.layer({ warningDelay: "1 hour" }),
        loggingInto(logOfTheTest(sessionId)),
      ),
    ),
    scope: Scope.makeUnsafe(),
  };
  try {
    await started.runtime.runPromise(TestClock.setTime(options.clockAt ?? 0));
    const host = await started.runtime.runPromise(
      startCoreHost({
        dataFolder,
        port: options.port ?? 0,
        access: Redacted.make(access),
        modules: modulesOf(options, started.read),
      }).pipe(Scope.provide(started.scope)),
    );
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

const stop = async ({ dataFolder, runtime, scope }: Started) => {
  try {
    await runtime.runPromise(Scope.close(scope, Exit.void));
  } finally {
    await runtime.dispose();
    hostsOnFolder.set(dataFolder, (hostsOnFolder.get(dataFolder) ?? 1) - 1);
  }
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
  endLog(sessionId);
  const own = [...running].filter(([, { startedBy }]) => startedBy === sessionId);
  for (const [url] of own) {
    running.delete(url);
  }
  await Promise.all(own.map(([, started]) => stop(started)));
  const folders = [...throwaway].flatMap(([folder, madeBy]) =>
    madeBy === sessionId ? [folder] : [],
  );
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
  for (const folder of folders) {
    throwaway.delete(folder);
  }
  endRepositories(sessionId);
};

const refuseOtherOrRunningFolder = (dataFolder: string): void => {
  refuseOtherFolder(dataFolder);
  if ((hostsOnFolder.get(dataFolder) ?? 0) > 0) {
    throw new Error(`A Host still runs on ${dataFolder}.`);
  }
};

const saveItemOfUnknownKind = (dataFolder: string, sessionId: string): void => {
  refuseOtherOrRunningFolder(dataFolder);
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

/** What stands in the database once it was rewritten as a crash at a message's hand-over leaves it. */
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
  dataFolder: string,
  message: string,
  marked: boolean,
): LeftAtTheHandOver => {
  refuseOtherOrRunningFolder(dataFolder);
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
  dataFolder: string,
  sessionId: string,
  closing: "failed" | "interrupted",
  endLine: string,
  forgetOpeners: boolean,
): void => {
  refuseOtherOrRunningFolder(dataFolder);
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
  { sessionId }: TestPage,
  dataFolder: string,
  hostId?: string,
): Promise<{ readonly dataFolder: string; readonly hostId: string }> => {
  refuseOtherOrRunningFolder(dataFolder);
  const copy = await mkdtemp(join(tmpdir(), "dm-bench-window-test-"));
  throwaway.set(copy, sessionId);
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

const replaceStoredImage = async (dataFolder: string, id: string, base64: string) => {
  refuseOtherFolder(dataFolder);
  if (!/^[0-9a-f-]{36}$/u.test(id)) {
    throw new Error(`${id} is no id of a stored image.`);
  }
  await writeFile(join(dataFolder, "files", id), Buffer.from(base64, "base64"));
};

const removeStoredImage = async (dataFolder: string, id: string) => {
  refuseOtherFolder(dataFolder);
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
  endHosts: (page: TestPage) => endHosts(page),
  /** The last lines the Hosts of the page's test logged, also once `endHosts` ended them. */
  hostLog: (page: TestPage) => hostLog(page),
  recordedMessage: (_context: unknown, recording?: string) =>
    recordedMessage(recording ?? plainTextAnswer),
  recordedMessages: (_context: unknown, recording?: string) =>
    recordedMessages(recording ?? plainTextAnswer),
  recordedSettings: (_context: unknown, recording?: string) =>
    recordedSettings(recording ?? plainTextAnswer),
  recordedImages: (_context: unknown, recording: string) => recordedImages(recording),
  saveItemOfUnknownKind: (_context: unknown, dataFolder: string, sessionId: string) =>
    saveItemOfUnknownKind(dataFolder, sessionId),
  leaveAsKilledAtTheHandOver: (
    _context: unknown,
    dataFolder: string,
    message: string,
    marked: boolean,
  ) => leaveAsKilledAtTheHandOver(dataFolder, message, marked),
  settleBackgroundTasks: (
    _context: unknown,
    dataFolder: string,
    sessionId: string,
    closing: "failed" | "interrupted",
    endLine: string,
    forgetOpeners: boolean,
  ) => settleBackgroundTasks(dataFolder, sessionId, closing, endLine, forgetOpeners),
  copyDataFolder: (page: TestPage, dataFolder: string, hostId?: string) =>
    copyDataFolder(page, dataFolder, hostId),
  replaceStoredImage: (_context: unknown, dataFolder: string, id: string, base64: string) =>
    replaceStoredImage(dataFolder, id, base64),
  removeStoredImage: (_context: unknown, dataFolder: string, id: string) =>
    removeStoredImage(dataFolder, id),
};

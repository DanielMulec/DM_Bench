/**
 * The launch test (#80): `node scripts/launch-test.ts --executable <executable> [--app <folder>]
 * [--no-sandbox]`, with `--app` naming a built app that is not packaged.
 */
import { coreMigrations, databaseFileName } from "@dm-bench/core/host";
import { harnessFilesIn } from "@dm-bench/host-program/test-modules";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stderr, stdout } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

import {
  followTree,
  identityOf,
  killAndConfirm,
  readProcesses,
  stillRunning,
} from "./launch-test/processes.ts";
import type { SeenProcess } from "./launch-test/processes.ts";
import { leaveUnsent, showsUnsent, typeForTheJournal } from "./launch-test/unsent.ts";

const stepLimitMillis = 60_000;
const afterKillLimitMillis = 10_000;
const shortLimitMillis = 10_000;
const pollMillis = 100;

const preparedDatabase = resolve(
  import.meta.dirname,
  "../programs/host/test-support/prepared-data",
  databaseFileName,
);
const prepared = {
  migrations: [1, 2, 3, 4, 5],
  sessionId: "c7eb1422-41fd-4c51-948d-5a15796da536",
  message:
    'Answer in Markdown and use no tools: a heading "Teas", one sentence with a **bold phrase**, a bullet list of four teas with one sentence on each, a table of two teas with their origin, a link to https://example.com, and this exact line outside any code block: <b>kept</b> <script>alert(1)</script>',
  answerHeading: "Teas",
};
const unsent = {
  beforeReload: "Typed before the Window reloads",
  beforeQuit: "Typed just before the quit",
};

const isExecutableFile = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const isAppFolder = (path: string): boolean =>
  existsSync(path) &&
  statSync(path).isDirectory() &&
  existsSync(join(path, "package.json")) &&
  statSync(join(path, "package.json")).isFile();

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const refuse = (message: string): never => {
  stderr.write(`${message}\n`);
  process.exit(2);
};

const switches = {
  executable: { type: "string" },
  app: { type: "string" },
  "no-sandbox": { type: "boolean", default: false },
} as const;
const readSwitches = () => {
  try {
    return parseArgs({ options: switches, strict: true }).values;
  } catch (error) {
    return refuse(reasonOf(error));
  }
};
const values = readSwitches();
const executable = resolve(values.executable ?? refuse("Name the executable with --executable."));
if (!isExecutableFile(executable)) {
  refuse(`${executable} is no executable file.`);
}
const appFolder = values.app === undefined ? undefined : resolve(values.app);
if (appFolder !== undefined && !isAppFolder(appFolder)) {
  refuse(`${appFolder} is no built app: no folder with a package.json.`);
}

const runFolder = mkdtempSync(join(tmpdir(), "dm-bench-launch-test-"));
const dataFolder = join(runFolder, "data");
const harnessFiles = join(runFolder, "harness-files");
const log = join(runFolder, "shell.log");
const screenshot = join(runFolder, "window.png");

const failures: Array<{ readonly step: string; readonly reason: string }> = [];
const step = async (name: string, work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    failures.push({ step: name, reason: reasonOf(error) });
  }
};

const withinLimit = <A>(work: Promise<A>, millis: number): Promise<A | undefined> =>
  Promise.race([work, sleep(millis, undefined, { ref: false })]);

const migrationsSaved = (): ReadonlyArray<{ readonly id: number; readonly name: string }> => {
  const database = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    return database
      .prepare("SELECT id, name FROM dm_bench_migrations ORDER BY id")
      .all()
      .map((row) => ({ id: Number(row["id"]), name: String(row["name"]) }));
  } finally {
    database.close();
  }
};

const debuggingPort = (): number | undefined => {
  const file = join(dataFolder, "debugging-port");
  const written = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const port = Number(written);
  return /^\d{1,5}$/u.test(written) && port >= 1 && port <= 65_535 ? port : undefined;
};

interface Started {
  readonly shell: ChildProcess;
  readonly ended: Promise<{ readonly code: number | null; readonly signal: string | null }>;
}

const hasEnded = (shell: ChildProcess) => shell.exitCode !== null || shell.signalCode !== null;

const startShell = async (): Promise<Started> => {
  const output = openSync(log, "a");
  const environment: NodeJS.ProcessEnv = { ...process.env, ...harnessFilesIn(harnessFiles) };
  delete environment["ELECTRON_RUN_AS_NODE"];
  try {
    const shell = spawn(
      executable,
      [
        ...(appFolder === undefined ? [] : [appFolder]),
        `--data-folder=${dataFolder}`,
        "--hidden",
        "--remote-debugging-port=0",
        "--no-modules",
        ...(values["no-sandbox"] ? ["--no-sandbox"] : []),
      ],
      { stdio: ["ignore", output, output], env: environment },
    );
    const ended = new Promise<{ code: number | null; signal: string | null }>((settle) => {
      shell.once("exit", (code, signal) => settle({ code, signal }));
    });
    shell.on("error", () => undefined);
    if (shell.pid !== undefined) {
      const pid = shell.pid;
      tree = followTree(pid, () => !hasEnded(shell));
    }
    await once(shell, "spawn");
    return { shell, ended };
  } finally {
    closeSync(output);
  }
};

const waitFor = async <A>(
  shell: ChildProcess,
  found: () => A | undefined | Promise<A | undefined>,
): Promise<A> => {
  const deadline = performance.now() + stepLimitMillis;
  for (;;) {
    const result = await found();
    if (result !== undefined) {
      return result;
    }
    if (hasEnded(shell)) {
      throw new Error(`the Shell ended with ${shell.exitCode ?? shell.signalCode}`);
    }
    if (performance.now() > deadline) {
      throw new Error(`not within ${stepLimitMillis / 1000} seconds`);
    }
    await sleep(pollMillis);
  }
};

const windowPage = (browser: Browser): Page | undefined =>
  browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => page.url().startsWith("dm-bench://window/"));

const quit = async ({ ended, shell }: Started) => {
  if (hasEnded(shell)) {
    throw new Error(`it had ended already, with ${shell.exitCode ?? shell.signalCode}`);
  }
  shell.kill("SIGTERM");
  const end = await withinLimit(ended, stepLimitMillis);
  if (end === undefined) {
    shell.kill("SIGKILL");
    const killed = await withinLimit(ended, afterKillLimitMillis);
    throw new Error(
      `it did not end within ${stepLimitMillis / 1000} seconds and ` +
        `${killed === undefined ? "still ran after SIGKILL" : "was killed"}`,
    );
  }
  if (end.code !== 0) {
    throw new Error(`it ended with ${end.code ?? end.signal}, not 0`);
  }
};

const noProcessLeft = async (followed: ReturnType<typeof followTree>) => {
  const deadline = performance.now() + stepLimitMillis;
  let left: ReadonlyArray<SeenProcess> = [...followed.seen.values()];
  let unread: string | undefined;
  while (left.length > 0 && performance.now() < deadline) {
    try {
      left = stillRunning(await readProcesses(deadline - performance.now()), followed.seen);
      unread = undefined;
    } catch (error) {
      unread = reasonOf(error);
    }
    if (left.length > 0) {
      await sleep(pollMillis);
    }
  }
  if (left.length > 0) {
    const targets = new Map(left.map((one) => [identityOf(one), one]));
    const { errors, running } = await killAndConfirm(
      targets,
      performance.now() + afterKillLimitMillis,
    );
    throw new Error(
      `${unread === undefined ? "left running" : `not confirmed ended (${unread})`}: ` +
        `${left.map(({ command, pid }) => `${pid} ${command}`).join("; ")}; ` +
        (running.length === 0 ? "killed" : `still running after SIGKILL: ${running.length}`) +
        (errors.length === 0 ? "" : `; ${errors.join("; ")}`),
    );
  }
  if (!followed.rootSeen()) {
    throw new Error("the Shell's own process was never seen, so its children cannot be told");
  }
};

let started: Started | undefined;
let processesSeen = 0;
let tree: ReturnType<typeof followTree> | undefined;
let browser: Browser | undefined;
let page: Page | undefined;
let screenshotNote = "no screenshot: no page was attached";

const takeScreenshot = async (window: Page) => {
  try {
    await window.screenshot({ path: screenshot, timeout: shortLimitMillis });
    screenshotNote = `the screenshot ${screenshot}`;
  } catch (error) {
    screenshotNote = `no screenshot: taking it failed: ${reasonOf(error)}`;
  }
};

const endStarted = async () => {
  const quitting = started;
  started = undefined;
  if (quitting !== undefined) {
    await step("quitting", () => quit(quitting));
  }
  const followed = tree;
  tree = undefined;
  if (followed !== undefined) {
    await step("leaving no process", () => noProcessLeft(followed));
    await followed.stop();
    processesSeen += followed.seen.size;
    const failure = followed.failure();
    if (failure !== undefined) {
      failures.push({ step: "following the Shell's processes", reason: failure });
    }
  }
  await withinLimit(browser?.close().catch(() => undefined) ?? Promise.resolve(), shortLimitMillis);
  browser = undefined;
};

let appEnded = Promise.resolve();
const endTheApp = () => {
  appEnded = appEnded.then(endStarted);
  return appEnded;
};

const endEverything = async () => {
  if (page !== undefined) {
    await takeScreenshot(page);
  }
  await endTheApp();
};
let ending: Promise<void> | undefined;
const endOnce = () => {
  ending ??= endEverything();
  return ending;
};

let reported = false;
const report = () => {
  if (reported) {
    return;
  }
  reported = true;
  if (failures.length === 0) {
    rmSync(runFolder, { recursive: true, force: true });
    stdout.write(
      "The launch test passed: the built app listed and opened the prepared Session, kept its " +
        "unsent text and image across a reload and a restart, and quit twice with none of its " +
        `${processesSeen} processes left.\n`,
    );
    return;
  }
  const logNote = existsSync(log) ? `the log ${log}` : "no log: the Shell never started";
  const lastLines = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(-30) : [];
  stderr.write(
    `${failures.map(({ reason, step: name }) => `The launch test failed at "${name}": ${reason}\n`).join("")}` +
      `Kept: the Data Folder ${dataFolder}, ${logNote}, ${screenshotNote}.\n` +
      `The log's last lines:\n${lastLines.join("\n")}\n`,
  );
  process.exitCode = 1;
};

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (ending === undefined) {
      failures.push({ step: "running", reason: `stopped by ${signal}` });
    }
    void endOnce().then(() => {
      report();
      process.exit(128 + osConstants.signals[signal]);
    });
  });
}

let current = "preparing the Data Folder";
const openWindow = async (name: string) => {
  current = name;
  rmSync(join(dataFolder, "debugging-port"), { force: true });
  if (ending !== undefined) {
    throw new Error("the launch test is ending");
  }
  started = await startShell();
  const { shell } = started;
  current = "reading the debugging port";
  const port = await waitFor(shell, debuggingPort);
  current = "attaching to the Window's page";
  const attached = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    timeout: stepLimitMillis,
  });
  browser = attached;
  const window = await waitFor(shell, () => windowPage(attached));
  page = window;
  return { shell, window };
};
const until = (shell: ChildProcess, done: () => Promise<boolean>) =>
  waitFor(shell, async () => ((await done()) ? true : undefined)).then(() => undefined);

try {
  mkdirSync(dataFolder, { mode: 0o700 });
  mkdirSync(harnessFiles, { mode: 0o700 });
  copyFileSync(preparedDatabase, join(dataFolder, databaseFileName));
  const before = migrationsSaved().map(({ id }) => id);
  if (JSON.stringify(before) !== JSON.stringify(prepared.migrations)) {
    throw new Error(`the prepared database holds migrations ${before.join(", ")}`);
  }
  const { shell, window } = await openWindow("starting the app");
  current = "finding the prepared Session in the sidebar";
  const row = window.locator(`a[data-session="${prepared.sessionId}"]`);
  await row.waitFor({ timeout: stepLimitMillis });
  current = "opening the prepared Session";
  await row.click({ timeout: stepLimitMillis });
  current = "showing the prepared message";
  await window.getByText(prepared.message, { exact: true }).waitFor({ timeout: stepLimitMillis });
  current = "showing the prepared answer";
  await window
    .getByRole("heading", { name: prepared.answerHeading, exact: true })
    .waitFor({ timeout: stepLimitMillis });
  current = "keeping unsent text and an image";
  await leaveUnsent(window, prepared.sessionId, unsent.beforeReload, (done) => until(shell, done));
  current = "showing them after the Window reloaded";
  await window.reload({ timeout: stepLimitMillis });
  await until(shell, () => showsUnsent(window, unsent.beforeReload));
  current = "typing just before the quit";
  await typeForTheJournal(window, unsent.beforeQuit);
  await endTheApp();
  if (failures.length === 0) {
    const again = await openWindow("starting the app again");
    current = "showing the text typed just before the quit, and the image";
    await until(again.shell, () => showsUnsent(again.window, unsent.beforeQuit));
  }
} catch (error) {
  if (ending === undefined) {
    failures.push({ step: current, reason: reasonOf(error) });
  }
}
await endOnce();
if (failures.length === 0) {
  await step("bringing the prepared data up to date", async () => {
    const saved = JSON.stringify(migrationsSaved());
    const known = JSON.stringify(coreMigrations.map(({ id, name }) => ({ id, name })));
    if (saved !== known) {
      throw new Error(`the database holds the migrations ${saved}, and this DM Bench ${known}`);
    }
  });
}
report();

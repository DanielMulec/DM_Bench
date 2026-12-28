/**
 * The launch test (#80): `node scripts/launch-test.ts --executable <executable> [--app <folder>]`,
 * with `--app` naming a built app that is not packaged.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stderr, stdout } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

import { addDescendants, kill, stillRunning } from "./launch-test/processes.ts";
import type { SeenProcess } from "./launch-test/processes.ts";

const stepLimitMillis = 60_000;
const pollMillis = 100;
const screenshotLimitMillis = 10_000;

const preparedData = resolve(import.meta.dirname, "../programs/host/test-support/prepared-data");
const prepared = {
  database: "dm-bench.sqlite",
  migrations: 5,
  sessionId: "c7eb1422-41fd-4c51-948d-5a15796da536",
  message:
    'Answer in Markdown and use no tools: a heading "Teas", one sentence with a **bold phrase**, a bullet list of four teas with one sentence on each, a table of two teas with their origin, a link to https://example.com, and this exact line outside any code block: <b>kept</b> <script>alert(1)</script>',
  answerHeading: "Teas",
};

const { values } = parseArgs({
  options: { executable: { type: "string" }, app: { type: "string" } },
  strict: true,
});
if (values.executable === undefined || !existsSync(values.executable)) {
  stderr.write("Name the executable to start with --executable <path>.\n");
  process.exit(2);
}
const executable = values.executable;
const appFolder = values.app === undefined ? [] : [resolve(values.app)];

const run = mkdtempSync(join(tmpdir(), "dm-bench-launch-test-"));
const dataFolder = join(run, "data");
const log = join(run, "shell.log");
const screenshot = join(run, "window.png");

const failures: Array<{ readonly step: string; readonly reason: string }> = [];
const seen = new Map<number, SeenProcess>();

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const step = async (name: string, work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    failures.push({ step: name, reason: reasonOf(error) });
  }
};

let startFailure: string | undefined;

const hasEnded = (app: ChildProcess) => app.exitCode !== null || app.signalCode !== null;

const within = async <A>(app: ChildProcess, found: () => A | undefined): Promise<A> => {
  const deadline = performance.now() + stepLimitMillis;
  for (;;) {
    const result = found();
    if (result !== undefined) {
      return result;
    }
    if (startFailure !== undefined) {
      throw new Error(`the app did not start: ${startFailure}`);
    }
    if (hasEnded(app)) {
      throw new Error(`the app ended with ${app.exitCode ?? app.signalCode}`);
    }
    if (performance.now() > deadline) {
      throw new Error(`not within ${stepLimitMillis / 1000} seconds`);
    }
    await sleep(pollMillis);
  }
};

const debuggingPort = (): number | undefined => {
  const file = join(dataFolder, "debugging-port");
  const port = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : Number.NaN;
  return Number.isInteger(port) && port > 0 ? port : undefined;
};

const windowPage = (browser: Browser): Page | undefined =>
  browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => page.url().startsWith("dm-bench://window/"));

const migrationsSaved = (): number => {
  const database = new DatabaseSync(join(dataFolder, prepared.database), { readOnly: true });
  try {
    const row = database.prepare("SELECT count(*) AS saved FROM dm_bench_migrations").get();
    return Number(row?.["saved"]);
  } finally {
    database.close();
  }
};

const appEnvironment = (): NodeJS.ProcessEnv => {
  const environment = { ...process.env };
  delete environment["ELECTRON_RUN_AS_NODE"];
  return environment;
};

const start = (): ChildProcess => {
  mkdirSync(dataFolder, { mode: 0o700 });
  copyFileSync(join(preparedData, prepared.database), join(dataFolder, prepared.database));
  const output = openSync(log, "a");
  const app = spawn(
    executable,
    [
      ...appFolder,
      `--data-folder=${dataFolder}`,
      "--hidden",
      "--remote-debugging-port=0",
      "--no-modules",
      // A GitHub runner on Linux does not allow Chromium's sandbox (#79).
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ],
    { stdio: ["ignore", output, output], env: appEnvironment() },
  );
  app.once("error", (error) => {
    startFailure = error.message;
  });
  return app;
};

const watchTree = (app: ChildProcess) => {
  if (app.pid !== undefined && !hasEnded(app)) {
    addDescendants(app.pid, seen);
  }
};

const quit = async (app: ChildProcess) => {
  if (app.pid === undefined) {
    return;
  }
  const exit = new Promise<string>((settle) => {
    app.once("exit", (code, signal) => settle(String(code ?? signal)));
  });
  app.kill("SIGTERM");
  const deadline = performance.now() + stepLimitMillis;
  while (!hasEnded(app) && performance.now() < deadline) {
    watchTree(app);
    await sleep(pollMillis);
  }
  if (!hasEnded(app)) {
    app.kill("SIGKILL");
    await exit;
    throw new Error(`it did not end within ${stepLimitMillis / 1000} seconds and was killed`);
  }
  const code = app.exitCode ?? app.signalCode;
  if (code !== 0) {
    throw new Error(`it ended with ${code}`);
  }
};

const noProcessLeft = async () => {
  const deadline = performance.now() + stepLimitMillis;
  while (stillRunning(seen).length > 0 && performance.now() < deadline) {
    await sleep(pollMillis);
  }
  const left = stillRunning(seen);
  if (left.length > 0) {
    kill(left);
    throw new Error(`killed what was left: ${left.map(({ pid }) => pid).join(", ")}`);
  }
};

const app = start();
let browser: Browser | undefined;
let current = "reading the debugging port";
try {
  const port = await within(app, debuggingPort);
  current = "attaching to the Window's page";
  const attached = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
    timeout: stepLimitMillis,
  });
  browser = attached;
  const page = await within(app, () => windowPage(attached));
  watchTree(app);
  try {
    current = "finding the prepared Session in the sidebar";
    const row = page.locator(`a[data-session="${prepared.sessionId}"]`);
    await row.waitFor({ timeout: stepLimitMillis });
    current = "opening the prepared Session";
    await row.click({ timeout: stepLimitMillis });
    current = "showing the prepared message";
    await page.getByText(prepared.message, { exact: true }).waitFor({ timeout: stepLimitMillis });
    current = "showing the prepared answer";
    await page
      .getByRole("heading", { name: prepared.answerHeading, exact: true })
      .waitFor({ timeout: stepLimitMillis });
    watchTree(app);
  } catch (error) {
    await page
      .screenshot({ path: screenshot, timeout: screenshotLimitMillis })
      .catch(() => undefined);
    throw error;
  }
} catch (error) {
  failures.push({ step: current, reason: reasonOf(error) });
}
await step("quitting", () => quit(app));
await step("leaving no process", noProcessLeft);
await browser?.close().catch(() => undefined);
if (failures.length === 0) {
  await step("bringing the prepared data up to date", async () => {
    const saved = migrationsSaved();
    if (saved <= prepared.migrations) {
      throw new Error(`the database holds ${saved} migrations, no more than the prepared data`);
    }
  });
}

if (failures.length === 0) {
  rmSync(run, { recursive: true, force: true });
  stdout.write(
    "The launch test passed: the built app listed and opened the prepared Session, and quit " +
      `with none of its ${seen.size} processes left.\n`,
  );
} else {
  const lastLines = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(-30) : [];
  stderr.write(
    `${failures.map(({ reason, step: name }) => `The launch test failed at "${name}": ${reason}\n`).join("")}` +
      `Kept: the Data Folder ${dataFolder}, the log ${log}` +
      `${existsSync(screenshot) ? `, the screenshot ${screenshot}` : ""}.\n` +
      `The log's last lines:\n${lastLines.join("\n")}\n`,
  );
  process.exitCode = 1;
}

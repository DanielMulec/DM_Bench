import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { HostModule, LoginShell } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { assert, vi } from "@effect/vitest";
import { Duration, Effect, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../host.ts";
import { withoutTitles, withoutTrust } from "./adapters.ts";
import { sleepDueIn } from "./sleeps.ts";
import { throwawayFolder } from "./throwaway-folders.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const recorded = ["PATH", "ELECTRON_RUN_AS_NODE", "LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"];

export const hostEnvironment = (set: Readonly<Record<string, string | undefined>>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const names = [...new Set([...recorded, ...Object.keys(set)])];
      const before = new Map(names.map((name) => [name, process.env[name]]));
      for (const name of names) {
        const value = set[name];
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        for (const [name, value] of before) {
          if (value === undefined) {
            delete process.env[name];
          } else {
            process.env[name] = value;
          }
        }
      }),
  );

const script = (file: string, body: string) => {
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};

export const linesOf = (file: string): ReadonlyArray<string> =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

export const folderIn = (folder: string, name: string) => {
  const made = join(folder, name);
  mkdirSync(made);
  return made;
};

const variablesIn = (file: string): ReadonlyMap<string, string> =>
  new Map(
    readFileSync(file, "utf8")
      .split("\0")
      .filter((entry) => entry.includes("="))
      .map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
  );

export const standIns = (claudeThen = "exit 1") =>
  Effect.gen(function* () {
    const folder = yield* throwawayFolder("dm-bench-login-shell-test-");
    const inherited = folderIn(folder, "inherited");
    const claudeRuns = folderIn(folder, "claude-runs");
    const claude = script(
      join(folder, "claude-to-install"),
      `{ printf 'program=%s\\0pid=%s\\0' "$0" "$$"; /usr/bin/env -0; } > '${claudeRuns}'/"$$.part"
count=$(/bin/ls '${claudeRuns}' | /usr/bin/grep -c 'run$')
/bin/mv '${claudeRuns}'/"$$.part" '${claudeRuns}'/"$count.$$.run"
${claudeThen}`,
    );
    const install = (into: string) => {
      copyFileSync(claude, join(into, "claude"));
      return join(into, "claude");
    };
    const installing = (into: string) => `/bin/cp '${claude}' '${join(into, "claude")}'`;
    const shellRuns = join(folder, "shell-runs");
    const numbered = `run=$(/usr/bin/wc -l < '${shellRuns}' | /usr/bin/tr -d ' ')`;
    const laterRun = `[ "$(/usr/bin/wc -l < '${shellRuns}')" -gt 1 ]`;
    const shell = (body: string, fallbackFolders: ReadonlyArray<string> = []): LoginShell => ({
      program: script(
        join(folder, "shell"),
        `echo "\${ELECTRON_RUN_AS_NODE-unset}" >> '${shellRuns}'\n${body}`,
      ),
      fallbackFolders,
    });
    const claudesVariables = () =>
      readdirSync(claudeRuns)
        .filter((name) => name.endsWith(".run"))
        .toSorted((one, other) => Number.parseInt(one, 10) - Number.parseInt(other, 10))
        .map((name) => variablesIn(join(claudeRuns, name)));
    const claudeRan = () =>
      claudesVariables().map((variables): Readonly<Record<string, string>> =>
        Object.fromEntries(
          ["program", ...recorded].map((name) => [name, variables.get(name) ?? "unset"]),
        ),
      );
    const release = join(folder, "release");
    const held = `while [ ! -e '${release}' ]; do /bin/sleep 0.02; done`;
    return {
      folder,
      inherited,
      install,
      installing,
      laterRun,
      numbered,
      shell,
      shellRuns: () => linesOf(shellRuns),
      claudeRan,
      claudesVariables,
      held,
      release: () => writeFileSync(release, ""),
    };
  });

export const answering = (path: string, before = "") =>
  `${before}\nPATH='${path}'; export PATH\neval "$2"`;

export const hostWith = (
  folder: string,
  loginShell: LoginShell | undefined,
  adapted: (module: HostModule) => HostModule = withoutTitles,
) =>
  Effect.gen(function* () {
    const configDir = join(folder, "claude-config");
    mkdirSync(configDir, { recursive: true });
    const module = claudeCodeAdapter({
      folders: { home: () => folder, configDir: () => configDir },
    });
    const host = yield* startHost({
      dataFolder: join(folder, "data"),
      port: 0,
      access,
      modules: [withoutTrust(adapted(module))],
      ...(loginShell === undefined ? null : { loginShell }),
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  });

export const sessionIn = (client: HostClient, folder: string) =>
  Effect.gen(function* () {
    const project = join(folder, "project");
    mkdirSync(project, { recursive: true });
    const { id } = yield* client.ProjectForFolder({ folder: project });
    const session = yield* client.StartSession({ projectId: id });
    return session.id;
  });

export const send = (client: HostClient, sessionId: SessionId) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: "Hello" });

const turnsOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
    (opened) => Option.getOrThrow(opened).turns,
  );

const waitLimitMillis = 15_000;

export const until = (holds: () => boolean) =>
  Effect.promise(() =>
    vi.waitUntil(holds, {
      interval: 10,
      timeout: waitLimitMillis,
      message: `This did not come: ${String(holds)}`,
    }),
  );

export const untilSleepsFor = Effect.fnUntraced(function* (millis: number) {
  const context = yield* Effect.context<never>();
  yield* until(() => Effect.runSyncWith(context)(sleepDueIn(millis)));
});

const untilTurn = (
  client: HostClient,
  sessionId: SessionId,
  number: number,
  awaited: "runs" | "ended",
) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.mapEffect(() => turnsOf(client, sessionId)),
    Stream.map((turns) => turns[number]),
    Stream.filter((turn) => turn !== undefined),
    Stream.filter(({ end }) => (end === null) === (awaited === "runs")),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeoutOrElse({
      duration: Duration.millis(waitLimitMillis),
      orElse: () => Effect.die(new Error(`This did not come: Turn ${number + 1} ${awaited}.`)),
    }),
    TestClock.withLive,
  );

export const turnRunning = (client: HostClient, sessionId: SessionId) =>
  untilTurn(client, sessionId, 0, "runs");

export const endedTurn = (client: HostClient, sessionId: SessionId, number = 0) =>
  Effect.map(
    untilTurn(client, sessionId, number, "ended"),
    ({ end }) => end ?? assert.fail("The Turn has no end."),
  );

const hasEnded = (pid: number): boolean => {
  const looked = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const state = looked.stdout?.trim();
  if (looked.error === undefined && looked.status === 0 && state !== "") {
    return state.startsWith("Z");
  }
  if (looked.error === undefined && looked.status === 1 && state === "" && looked.stderr === "") {
    return true;
  }
  return assert.fail(
    `ps could not tell whether ${pid} runs: ${looked.error?.message ?? looked.signal ?? `${looked.status} ${looked.stderr}`}`,
  );
};

export const untilEnded = (pids: ReadonlyArray<number>) => {
  let left = pids;
  return until(() => {
    left = left.filter((pid) => !hasEnded(pid));
    return left.length === 0;
  });
};

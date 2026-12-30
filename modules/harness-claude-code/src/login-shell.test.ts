/**
 * Small scripts stand in for the login shell and for `claude`, which the real Harness Adapter
 * looks up on the Host's `PATH`; that `PATH` names only the test's own folders, so the user's
 * shell and Claude Code never run.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { LoginShell } from "@dm-bench/core/host";
import { HarnessMissing, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "./host.ts";
import { withoutTitles, withoutTrust } from "./test-support/adapters.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const recorded = ["PATH", "ELECTRON_RUN_AS_NODE", "LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"];

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-login-shell-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

/** The Host's own environment as the test sets it, put back as it was once the test ends. */
const hostEnvironment = (set: Readonly<Record<string, string>>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = new Map(recorded.map((name) => [name, process.env[name]]));
      for (const name of recorded) {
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

const linesOf = (file: string): ReadonlyArray<string> =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

const folderIn = (folder: string, name: string) => {
  const made = join(folder, name);
  mkdirSync(made);
  return made;
};

/** A folder for one test: its Host's own `PATH` is `inherited`, and `claude` notes each run. */
const standIns = Effect.gen(function* () {
  const folder = yield* throwawayFolder;
  const inherited = folderIn(folder, "inherited");
  const claudeRuns = join(folder, "claude-runs");
  const claude = script(
    join(folder, "claude-to-install"),
    `printf '%s|%s|%s|%s|%s|%s|%s\\n' "$0" ${recorded.map((name) => `"\${${name}-unset}"`).join(" ")} >> '${claudeRuns}'\nexit 1`,
  );
  const install = (into: string) => {
    copyFileSync(claude, join(into, "claude"));
    return join(into, "claude");
  };
  const installing = (into: string) => `/bin/cp '${claude}' '${join(into, "claude")}'`;
  const shellRuns = join(folder, "shell-runs");
  const laterRun = `[ "$(/usr/bin/wc -l < '${shellRuns}')" -gt 1 ]`;
  const shell = (body: string, fallbackFolders: ReadonlyArray<string> = []): LoginShell => ({
    program: script(
      join(folder, "shell"),
      `echo "\${ELECTRON_RUN_AS_NODE-unset}" >> '${shellRuns}'\n${body}`,
    ),
    fallbackFolders,
  });
  const claudeRan = () =>
    linesOf(claudeRuns).map((line): Readonly<Record<string, string>> => {
      const [program = "", ...values] = line.split("|");
      return Object.fromEntries([
        ["program", program],
        ...recorded.map((name, at) => [name, values[at] ?? ""] as const),
      ]);
    });
  const release = join(folder, "release");
  const held = `while [ ! -e '${release}' ]; do /bin/sleep 0.02; done`;
  return {
    folder,
    inherited,
    install,
    installing,
    laterRun,
    shell,
    shellRuns: () => linesOf(shellRuns),
    claudeRan,
    held,
    release: () => writeFileSync(release, ""),
  };
});

const answering = (path: string, before = "") =>
  `${before}\nPATH='${path}'; export PATH\neval "$2"`;

const hostWith = (folder: string, loginShell: LoginShell | undefined) =>
  Effect.gen(function* () {
    const configDir = folderIn(folder, "claude-config");
    const module = claudeCodeAdapter({
      folders: { home: () => folder, configDir: () => configDir },
    });
    const host = yield* startHost({
      dataFolder: join(folder, "data"),
      port: 0,
      access,
      modules: [withoutTrust(withoutTitles(module))],
      ...(loginShell === undefined ? null : { loginShell }),
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  });

const sessionIn = (client: HostClient, folder: string) =>
  Effect.gen(function* () {
    const project = join(folder, "project");
    mkdirSync(project, { recursive: true });
    const { id } = yield* client.ProjectForFolder({ folder: project });
    const session = yield* client.StartSession({ projectId: id });
    return session.id;
  });

const send = (client: HostClient, sessionId: SessionId) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: "Hello" });

const turnsOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
    (opened) => Option.getOrThrow(opened).turns,
  );

const until = Effect.fnUntraced(function* (client: HostClient, holds: () => boolean) {
  for (let asked = 0; !holds(); asked += 1) {
    if (asked > 20_000) {
      return yield* Effect.die(new Error("What the test waits for did not come."));
    }
    yield* client.DescribeHost();
  }
});

const turnRunning = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; ; asked += 1) {
    const [turn] = yield* turnsOf(client, sessionId);
    if (turn !== undefined && turn.end === null) {
      return;
    }
    if (asked > 20_000) {
      return yield* Effect.die(new Error("The Turn did not begin."));
    }
  }
});

const endedTurn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  number = 0,
) {
  for (let asked = 0; ; asked += 1) {
    const end = (yield* turnsOf(client, sessionId))[number]?.end ?? null;
    if (end !== null) {
      return end;
    }
    if (asked > 20_000) {
      return yield* Effect.die(new Error("The Turn did not end."));
    }
  }
});

const sleepDueAt = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at === timestamp + millis);
    }),
  );

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Whether the process has ended, its parent having taken note of that (`wait`) or not. */
const hasEnded = (pid: number): boolean => {
  const looked = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const state = looked.stdout?.trim();
  if (looked.error === undefined && looked.status === 0 && state !== "") {
    return state.startsWith("Z");
  }
  // Where no process has the id, `ps` ends with 1 and prints nothing (seen on macOS 27.2.1).
  if (looked.error === undefined && looked.status === 1 && state === "" && looked.stderr === "") {
    return true;
  }
  return assert.fail(
    `ps could not tell whether ${pid} runs: ${looked.error?.message ?? looked.signal ?? `${looked.status} ${looked.stderr}`}`,
  );
};

/**
 * Which of the killed processes still run after at most 200 looks. What a killed shell had started
 * is no child of the Host: it ends on its own time, and `init` takes note of that.
 */
const leftRunning = (pids: ReadonlyArray<number>): ReadonlyArray<number> => {
  let left = pids;
  for (let looks = 0; looks < 200 && left.length > 0; looks += 1) {
    left = left.filter((pid) => !hasEnded(pid));
  }
  return left;
};

describe("the login shell's environment", () => {
  it.effect(
    "the Host gives out its address while a capture that never answers still runs, and its stop ends the shell and what the shell started",
    () =>
      Effect.gen(function* () {
        const { folder, inherited, shell } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const pids = join(folder, "pids");
        const { described, running, whileAnswering } = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* hostWith(
              folder,
              shell(
                `/bin/sleep 600 &\necho $! >> '${pids}'\necho $$ >> '${pids}'\nexec /bin/sleep 600`,
              ),
            );
            const described = yield* client.DescribeHost();
            yield* until(client, () => linesOf(pids).length === 2);
            const running = linesOf(pids).map(Number);
            yield* client.DescribeHost();
            return { described, running, whileAnswering: running.map((pid) => isRunning(pid)) };
          }),
        );

        assert.isNotNull(described.harness);
        assert.lengthOf(running, 2);
        assert.deepStrictEqual(whileAnswering, [true, true]);
        assert.deepStrictEqual(leftRunning(running), []);
      }),
  );

  it.effect(
    "a Turn sent while the capture is held waits for it, and starts the Harness on the captured PATH and not on the Host's own",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, held, inherited, install, release, shell, shellRuns } =
          yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        install(inherited);
        const captured = folderIn(folder, "captured");
        const capturedClaude = install(captured);
        const client = yield* hostWith(folder, shell(answering(`${captured}:${inherited}`, held)));
        const sessionId = yield* sessionIn(client, folder);
        yield* send(client, sessionId);
        yield* turnRunning(client, sessionId);
        yield* until(client, () => shellRuns().length === 1);
        const whileHeld = claudeRan();

        release();
        const end = yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(whileHeld, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => [run["program"], run["PATH"]]),
          [[capturedClaude, `${captured}:${inherited}`]],
        );
        assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
        assert.lengthOf(shellRuns(), 1);
      }),
  );

  it.effect(
    "asking what the Harness offers while the capture is held waits for it, and starts the Harness on the captured PATH",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, held, inherited, install, release, shell } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        install(inherited);
        const captured = folderIn(folder, "captured");
        const capturedClaude = install(captured);
        const client = yield* hostWith(folder, shell(answering(`${captured}:${inherited}`, held)));
        const sessionId = yield* sessionIn(client, folder);
        const told = yield* Queue.unbounded<unknown>();
        yield* client.OpenSessionSettings({ sessionId }).pipe(
          Stream.runForEach((settings) => Queue.offer(told, settings)),
          Effect.forkScoped,
        );
        yield* Queue.take(told);
        const whileHeld = claudeRan();

        release();
        yield* until(client, () => claudeRan().length === 1);

        assert.deepStrictEqual(whileHeld, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => [run["program"], run["PATH"]]),
          [[capturedClaude, `${captured}:${inherited}`]],
        );
      }),
  );

  it.effect(
    "a Turn stopped while the capture is held ends as interrupted at once, its Harness never starts, and the capture goes on for the next Turn",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, held, inherited, install, release, shell, shellRuns } =
          yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const captured = folderIn(folder, "captured");
        install(captured);
        const client = yield* hostWith(folder, shell(answering(`${captured}:${inherited}`, held)));
        const sessionId = yield* sessionIn(client, folder);
        yield* send(client, sessionId);
        yield* turnRunning(client, sessionId);

        yield* client.StopTurn({ sessionId });
        const stopped = yield* endedTurn(client, sessionId);
        const ranWhileHeld = claudeRan();
        release();
        yield* until(client, () => (process.env["PATH"] ?? "").startsWith(captured));
        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId, 1);

        assert.strictEqual(stopped.reason, "interrupted");
        assert.deepStrictEqual(ranWhileHeld, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${captured}:${inherited}`],
        );
        assert.lengthOf(shellRuns(), 1);
      }),
  );

  it.effect(
    "a Turn sent after the capture answered starts at once, with no capture of its own",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, laterRun, shell, shellRuns } =
          yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const captured = folderIn(folder, "captured");
        install(captured);
        const client = yield* hostWith(
          folder,
          shell(answering(`${captured}:${inherited}`, `${laterRun} && exec /bin/sleep 600`)),
        );
        yield* until(client, () => (process.env["PATH"] ?? "").startsWith(captured));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${captured}:${inherited}`],
        );
        assert.lengthOf(shellRuns(), 1);
      }),
  );

  it.effect(
    "a capture that gives no answer within 5 seconds lets the Turn start on the Host's own PATH with the fallback folders that exist added last",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell, shellRuns } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const existing = folderIn(folder, "fallback-existing");
        install(existing);
        const missing = join(folder, "fallback-missing");
        const client = yield* hostWith(
          folder,
          shell("exec /bin/sleep 600", [missing, inherited, existing]),
        );
        const sessionId = yield* sessionIn(client, folder);
        yield* send(client, sessionId);
        yield* turnRunning(client, sessionId);
        yield* until(client, () => shellRuns().length === 1);
        for (let asked = 0; !(yield* sleepDueAt(5000)); asked += 1) {
          assert.isBelow(asked, 20_000, "The capture's limit did not begin.");
          yield* client.DescribeHost();
        }

        yield* TestClock.adjust(Duration.millis(4999));
        yield* client.DescribeHost();
        const justBefore = claudeRan();
        yield* TestClock.adjust(Duration.millis(1));
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(justBefore, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${inherited}:${existing}`],
        );
      }),
  );

  it.effect(
    "a program that was not found and is there for one fresh capture, in a folder only that capture names, is found, and no notice says it is missing",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, installing, laterRun, shell, shellRuns } =
          yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const first = folderIn(folder, "first");
        const fresh = folderIn(folder, "fresh");
        const client = yield* hostWith(
          folder,
          shell(
            `if ${laterRun}; then ${installing(fresh)}; PATH='${fresh}:${first}'; else PATH='${first}'; fi\nexport PATH\neval "$2"`,
          ),
        );
        yield* until(client, () => (process.env["PATH"] ?? "").startsWith(first));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        const end = yield* endedTurn(client, sessionId);

        assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
        assert.deepStrictEqual(
          claudeRan().map((run) => [run["program"], run["PATH"]]),
          [[join(fresh, "claude"), `${fresh}:${first}:${inherited}`]],
        );
        assert.lengthOf(shellRuns(), 2);
      }),
  );

  it.effect(
    "a program still not there after one fresh capture, and no more, is reported as missing",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, shell, shellRuns } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const client = yield* hostWith(folder, shell(answering(inherited)));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        const end = yield* endedTurn(client, sessionId);

        assert.strictEqual(end.reason, "failed");
        assert.deepStrictEqual(end.stopReason, new HarnessMissing({}));
        assert.deepStrictEqual(claudeRan(), []);
        assert.lengthOf(shellRuns(), 2);
      }),
  );

  it.effect(
    "ignores what the shell prints around the markers, however much, puts its folders first and none twice, and takes each other variable only where the Host has none, an empty one counting as one it has",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns;
        const other = folderIn(folder, "other");
        yield* hostEnvironment({
          PATH: `${inherited}:${other}`,
          LANG: "de_AT.UTF-8",
          SSH_AUTH_SOCK: "",
        });
        const captured = folderIn(folder, "captured");
        const tools = folderIn(folder, "tools");
        install(captured);
        const greeting = `/usr/bin/head -c 2000000 /dev/zero | /usr/bin/tr '\\0' 'x'\nprintf 'PATH=/printed/by/the/profile'`;
        const exported =
          "LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8 LC_CTYPE=en_US.UTF-8 SSH_AUTH_SOCK=/tmp/agent.sock; export LANG LC_ALL LC_CTYPE SSH_AUTH_SOCK";
        const client = yield* hostWith(
          folder,
          shell(
            `${answering(`${captured}:${inherited}:${tools}:${inherited}`, `${greeting}\n${exported}`)}\necho 'PATH=/printed/after'`,
          ),
        );
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(claudeRan(), [
          {
            program: join(captured, "claude"),
            PATH: `${captured}:${inherited}:${tools}:${other}`,
            ELECTRON_RUN_AS_NODE: "unset",
            LANG: "de_AT.UTF-8",
            LC_ALL: "en_GB.UTF-8",
            LC_CTYPE: "en_US.UTF-8",
            SSH_AUTH_SOCK: "",
          },
        ]);
      }),
  );

  it.effect("takes each of the other variables the Host has none of, and keeps those it has", () =>
    Effect.gen(function* () {
      const { claudeRan, folder, inherited, install, shell } = yield* standIns;
      yield* hostEnvironment({ PATH: inherited, LC_ALL: "de_AT.UTF-8", LC_CTYPE: "" });
      install(inherited);
      const exported =
        "LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8 LC_CTYPE=en_US.UTF-8 SSH_AUTH_SOCK=/tmp/agent.sock; export LANG LC_ALL LC_CTYPE SSH_AUTH_SOCK";
      const client = yield* hostWith(folder, shell(answering(inherited, exported)));
      const sessionId = yield* sessionIn(client, folder);

      yield* send(client, sessionId);
      yield* endedTurn(client, sessionId);

      assert.deepStrictEqual(
        claudeRan().map(({ LANG, LC_ALL, LC_CTYPE, SSH_AUTH_SOCK }) => ({
          LANG,
          LC_ALL,
          LC_CTYPE,
          SSH_AUTH_SOCK,
        })),
        [
          {
            LANG: "en_GB.UTF-8",
            LC_ALL: "de_AT.UTF-8",
            LC_CTYPE: "",
            SSH_AUTH_SOCK: "/tmp/agent.sock",
          },
        ],
      );
    }),
  );

  it.effect(
    "takes a whole answer once the shell ended well, though a process it started keeps its output open, and ends that process",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited });
        const captured = folderIn(folder, "captured");
        install(captured);
        const pid = join(folder, "pid");
        const client = yield* hostWith(
          folder,
          shell(answering(`${captured}:${inherited}`, `/bin/sleep 600 &\necho $! > '${pid}'`)),
        );
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${captured}:${inherited}`],
        );
        yield* until(client, () => !isRunning(Number(linesOf(pid)[0])));
      }),
  );

  it.effect(
    "ignores the answer of a shell that failed, and appends the fallback folders to the Host's own PATH as it is",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns;
        yield* hostEnvironment({ PATH: `${inherited}:` });
        const captured = folderIn(folder, "captured");
        install(captured);
        const client = yield* hostWith(
          folder,
          shell(
            `${answering(`${captured}:${inherited}`, "LANG=en_GB.UTF-8; export LANG")}\nexit 3`,
            [captured],
          ),
        );
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(
          claudeRan().map((run) => [run["PATH"], run["LANG"]]),
          [[`${inherited}::${captured}`, "unset"]],
        );
      }),
  );

  it.effect("appends the fallback folders to an empty PATH of the Host's as it is", () =>
    Effect.gen(function* () {
      const { claudeRan, folder, install, shell } = yield* standIns;
      yield* hostEnvironment({ PATH: "" });
      const fallback = folderIn(folder, "fallback");
      install(fallback);
      const client = yield* hostWith(folder, shell("exit 3", [fallback]));
      const sessionId = yield* sessionIn(client, folder);

      yield* send(client, sessionId);
      yield* endedTurn(client, sessionId);

      assert.deepStrictEqual(
        claudeRan().map((run) => run["PATH"]),
        [`:${fallback}`],
      );
    }),
  );

  it.effect(
    "a process the Host starts, the shell and the Harness, does not have ELECTRON_RUN_AS_NODE",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell, shellRuns } = yield* standIns;
        yield* hostEnvironment({ PATH: inherited, ELECTRON_RUN_AS_NODE: "1" });
        install(inherited);
        const client = yield* hostWith(folder, shell(answering(inherited)));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(shellRuns(), ["unset"]);
        assert.deepStrictEqual(
          claudeRan().map((run) => run["ELECTRON_RUN_AS_NODE"]),
          ["unset"],
        );
      }),
  );

  it.effect("a Host handed no capture starts the Harness at once, on its own PATH", () =>
    Effect.gen(function* () {
      const { claudeRan, folder, inherited, install, shellRuns } = yield* standIns;
      yield* hostEnvironment({ PATH: inherited });
      install(inherited);
      const client = yield* hostWith(folder, undefined);
      const sessionId = yield* sessionIn(client, folder);

      yield* send(client, sessionId);
      const end = yield* endedTurn(client, sessionId);

      assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
      assert.deepStrictEqual(
        claudeRan().map((run) => run["PATH"]),
        [inherited],
      );
      assert.deepStrictEqual(shellRuns(), []);
    }),
  );
});

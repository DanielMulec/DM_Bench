/**
 * The login shell's environment at the Host's connection: small scripts stand in for the shell
 * and for `claude`, which the real Harness Adapter looks up on the Host's `PATH`. The user's own
 * shell and Claude Code never run. Time passes on the test clock only, apart from the scripts.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { loginShellLimit, startHost } from "@dm-bench/core/host";
import type { HostModule, LoginShell } from "@dm-bench/core/host";
import { HarnessMissing, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { agentSdk, claudeCodeAdapter } from "./host.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const systemPath = "/usr/bin:/bin";
const variables = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK", "ELECTRON_RUN_AS_NODE"];

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-login-shell-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

/** The Host's own environment as the test sets it, put back as it was once the test ends. */
const hostEnvironment = (set: Readonly<Record<string, string>>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = new Map(variables.map((name) => [name, process.env[name]]));
      for (const name of variables) {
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

const fields = ["PATH", "ELECTRON_RUN_AS_NODE", "LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"];

/** A folder for one test, with a stand-in `claude` that notes its environment and fails. */
const standIns = Effect.gen(function* () {
  const folder = yield* throwawayFolder;
  const bin = join(folder, "bin");
  mkdirSync(bin);
  const claudeRuns = join(folder, "claude-runs");
  const claude = script(
    join(folder, "claude-to-install"),
    `printf '%s|%s|%s|%s|%s|%s\\n' ${fields.map((name) => `"\${${name}-unset}"`).join(" ")} >> '${claudeRuns}'\nexit 1`,
  );
  const installing = (into: string) => `/bin/cp '${claude}' '${join(into, "claude")}'`;
  const install = (into: string) => copyFileSync(claude, join(into, "claude"));
  const shellRuns = join(folder, "shell-runs");
  const shell = (body: string): LoginShell => ({
    program: script(
      join(folder, "shell"),
      `echo "\${ELECTRON_RUN_AS_NODE-unset}" >> '${shellRuns}'\n${body}`,
    ),
    fallbackFolders: [],
  });
  const claudeRan = () =>
    linesOf(claudeRuns).map((line): Readonly<Record<string, string>> => {
      const values = line.split("|");
      return Object.fromEntries(fields.map((name, at) => [name, values[at] ?? ""]));
    });
  const laterRun = `[ "$(wc -l < '${shellRuns}')" -gt 1 ]`;
  return {
    folder,
    bin,
    install,
    installing,
    laterRun,
    shell,
    shellRuns: () => linesOf(shellRuns),
    claudeRan,
  };
});

const answering = (path: string, before = "") =>
  `${before}\nPATH='${path}'; export PATH\neval "$2"`;

const withoutTitles = (module: HostModule): HostModule => {
  const { harnessAdapter } = module;
  return harnessAdapter === undefined
    ? module
    : {
        ...module,
        harnessAdapter: (host) => {
          const { makeTitle: _made, ...adapter } = harnessAdapter(host);
          return adapter;
        },
      };
};

const hostWith = (folder: string, loginShell: LoginShell | undefined) =>
  Effect.gen(function* () {
    const configDir = join(folder, "claude-config");
    mkdirSync(configDir);
    const module = claudeCodeAdapter({
      sdk: agentSdk,
      folders: { home: () => folder, configDir: () => configDir },
    });
    const host = yield* startHost({
      dataFolder: join(folder, "data"),
      port: 0,
      access,
      modules: [withoutTitles(module)],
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

const askWhatItOffers = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runDrain, Effect.forkScoped);

const turnEnd = (client: HostClient, sessionId: SessionId) =>
  Effect.map(
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
    (opened) => Option.getOrThrow(opened).turns[0]?.end ?? null,
  );

/** Asks the Host round after round, as real time passes for the scripts, until `holds`. */
const until = Effect.fnUntraced(function* (client: HostClient, holds: () => boolean) {
  for (let asked = 0; !holds(); asked += 1) {
    if (asked > 20_000) {
      return yield* Effect.die(new Error("What the test waits for did not come."));
    }
    yield* client.DescribeHost();
  }
});

const endedTurn = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  let end = yield* turnEnd(client, sessionId);
  for (let asked = 0; end === null; asked += 1) {
    if (asked > 20_000) {
      return yield* Effect.die(new Error("The Turn did not end."));
    }
    end = yield* turnEnd(client, sessionId);
  }
  return end;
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

describe("the login shell's environment", () => {
  it.effect(
    "the Host gives out its address while a capture that never answers still runs, and its stop ends the shell",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { folder, shell } = yield* standIns;
        const pidFile = join(folder, "shell-pid");
        const { pid, described } = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* hostWith(folder, shell(`echo $$ > '${pidFile}'\nexec sleep 600`));
            const described = yield* client.DescribeHost();
            yield* until(client, () => linesOf(pidFile).length > 0);
            const pid = Number(linesOf(pidFile)[0]);
            assert.isTrue(isRunning(pid));
            return { pid, described };
          }),
        );

        assert.isNotNull(described.harness);
        assert.isFalse(isRunning(pid));
      }),
  );

  it.effect(
    "a Turn sent while the capture is held, and asking what the Harness offers, start it once the capture answers, on its PATH",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { bin, claudeRan, folder, installing, shell, shellRuns } = yield* standIns;
        const release = join(folder, "release");
        const client = yield* hostWith(
          folder,
          shell(
            answering(
              `${bin}:${systemPath}`,
              `${installing(bin)}\nwhile [ ! -e '${release}' ]; do sleep 0.02; done`,
            ),
          ),
        );
        const sessionId = yield* sessionIn(client, folder);
        yield* askWhatItOffers(client, sessionId);
        yield* send(client, sessionId);
        yield* until(client, () => existsSync(join(bin, "claude")));
        const beforeTheAnswer = claudeRan();

        writeFileSync(release, "");
        const end = yield* endedTurn(client, sessionId);
        yield* until(client, () => claudeRan().length === 2);

        assert.deepStrictEqual(beforeTheAnswer, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${bin}:${systemPath}`, `${bin}:${systemPath}`],
        );
        assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
        assert.lengthOf(shellRuns(), 1);
      }),
  );

  it.effect(
    "a Turn sent after the capture answered starts at once, with no capture of its own",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { bin, claudeRan, folder, install, laterRun, shell, shellRuns } = yield* standIns;
        install(bin);
        const client = yield* hostWith(
          folder,
          shell(answering(`${bin}:${systemPath}`, `${laterRun} && exec sleep 600`)),
        );
        yield* until(client, () => (process.env["PATH"] ?? "").startsWith(bin));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${bin}:${systemPath}`],
        );
        assert.lengthOf(shellRuns(), 1);
      }),
  );

  it.effect(
    "a capture that gives no answer within its limit lets the Turn start on the Host's own PATH with the fallback folders that exist added last",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { claudeRan, folder, install, shell, shellRuns } = yield* standIns;
        const existing = join(folder, "fallback-existing");
        mkdirSync(existing);
        install(existing);
        const missing = join(folder, "fallback-missing");
        const client = yield* hostWith(folder, {
          ...shell("exec sleep 600"),
          fallbackFolders: [missing, systemPath.split(":")[0] ?? "", existing],
        });
        const sessionId = yield* sessionIn(client, folder);
        yield* send(client, sessionId);
        yield* until(client, () => shellRuns().length === 1);
        for (let asked = 0; !(yield* sleepDueAt(Duration.toMillis(loginShellLimit))); asked += 1) {
          assert.isBelow(asked, 20_000, "The capture's limit did not begin.");
          yield* client.DescribeHost();
        }
        const beforeTheLimit = claudeRan();

        yield* TestClock.adjust(loginShellLimit);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(beforeTheLimit, []);
        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${systemPath}:${existing}`],
        );
      }),
  );

  it.effect(
    "a program that was not found and is there for one fresh capture is found, and no notice says it is missing",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { bin, claudeRan, folder, installing, laterRun, shell, shellRuns } = yield* standIns;
        const client = yield* hostWith(
          folder,
          shell(answering(`${bin}:${systemPath}`, `${laterRun} && ${installing(bin)}`)),
        );
        yield* until(client, () => (process.env["PATH"] ?? "").startsWith(bin));
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        const end = yield* endedTurn(client, sessionId);

        assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
        assert.deepStrictEqual(
          claudeRan().map((run) => run["PATH"]),
          [`${bin}:${systemPath}`],
        );
        assert.lengthOf(shellRuns(), 2);
      }),
  );

  it.effect(
    "a program still not there after one fresh capture, and no more, is reported as missing",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { bin, claudeRan, folder, shell, shellRuns } = yield* standIns;
        const client = yield* hostWith(folder, shell(answering(`${bin}:${systemPath}`)));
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
    "ignores what the shell prints around the markers, puts its folders first and none twice, and takes each other variable only where the Host has none",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: `${systemPath}:/usr/sbin`, LANG: "de_AT.UTF-8" });
        const { bin, claudeRan, folder, install, shell } = yield* standIns;
        install(bin);
        const greeting = "echo 'Welcome back'; printf 'PATH=/printed/by/the/profile'";
        const client = yield* hostWith(
          folder,
          shell(
            `${answering(
              `${bin}:/usr/bin:/opt/tools:/usr/bin`,
              `${greeting}\nLANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8 LC_CTYPE=en_US.UTF-8 SSH_AUTH_SOCK=/tmp/agent.sock; export LANG LC_ALL LC_CTYPE SSH_AUTH_SOCK`,
            )}\necho 'PATH=/printed/after'`,
          ),
        );
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(claudeRan(), [
          {
            PATH: `${bin}:/usr/bin:/opt/tools:/bin:/usr/sbin`,
            ELECTRON_RUN_AS_NODE: "unset",
            LANG: "de_AT.UTF-8",
            LC_ALL: "en_GB.UTF-8",
            LC_CTYPE: "en_US.UTF-8",
            SSH_AUTH_SOCK: "/tmp/agent.sock",
          },
        ]);
      }),
  );

  it.effect(
    "ignores the answer of a shell that failed, and goes on with the Host's own PATH and the fallback folders",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath });
        const { bin, claudeRan, folder, install, shell } = yield* standIns;
        install(bin);
        const client = yield* hostWith(folder, {
          ...shell(`${answering(`${bin}:${systemPath}`, "LANG=en_GB.UTF-8; export LANG")}\nexit 3`),
          fallbackFolders: [bin],
        });
        const sessionId = yield* sessionIn(client, folder);

        yield* send(client, sessionId);
        yield* endedTurn(client, sessionId);

        assert.deepStrictEqual(
          claudeRan().map((run) => [run["PATH"], run["LANG"]]),
          [[`${systemPath}:${bin}`, "unset"]],
        );
      }),
  );

  it.effect(
    "a process the Host starts, the shell and the Harness, does not have ELECTRON_RUN_AS_NODE",
    () =>
      Effect.gen(function* () {
        yield* hostEnvironment({ PATH: systemPath, ELECTRON_RUN_AS_NODE: "1" });
        const { bin, claudeRan, folder, install, shell, shellRuns } = yield* standIns;
        install(bin);
        const client = yield* hostWith(folder, shell(answering(`${bin}:${systemPath}`)));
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
      const { bin, claudeRan, folder, install, shellRuns } = yield* standIns;
      yield* hostEnvironment({ PATH: `${bin}:${systemPath}` });
      install(bin);
      const client = yield* hostWith(folder, undefined);
      const sessionId = yield* sessionIn(client, folder);

      yield* send(client, sessionId);
      const end = yield* endedTurn(client, sessionId);

      assert.notDeepEqual(end.stopReason, new HarnessMissing({}));
      assert.deepStrictEqual(
        claudeRan().map((run) => run["PATH"]),
        [`${bin}:${systemPath}`],
      );
      assert.deepStrictEqual(shellRuns(), []);
    }),
  );
});

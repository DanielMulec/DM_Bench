import { HarnessMissing } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { join } from "node:path";

import {
  answering,
  endedTurn,
  folderIn,
  hostEnvironment,
  hostWith,
  linesOf,
  send,
  sessionIn,
  standIns,
  turnRunning,
  until,
  untilEnded,
  untilSleepsFor,
} from "./test-support/login-shells.ts";
import { isRunning } from "./test-support/processes.ts";

describe("the login shell's environment", () => {
  it.effect(
    "the Host gives out its address while a capture that never answers still runs, and its stop ends the shell and what the shell started",
    () =>
      Effect.gen(function* () {
        const { folder, inherited, shell } = yield* standIns();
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
            yield* until(() => linesOf(pids).length === 2);
            const running = linesOf(pids).map(Number);
            yield* client.DescribeHost();
            return { described, running, whileAnswering: running.map((pid) => isRunning(pid)) };
          }),
        );

        assert.isNotNull(described.harness);
        assert.lengthOf(running, 2);
        assert.deepStrictEqual(whileAnswering, [true, true]);
        yield* untilEnded(running);
      }),
  );

  it.effect(
    "a Turn sent while the capture is held waits for it, and starts the Harness on the captured PATH and not on the Host's own",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, held, inherited, install, release, shell, shellRuns } =
          yield* standIns();
        yield* hostEnvironment({ PATH: inherited });
        install(inherited);
        const captured = folderIn(folder, "captured");
        const capturedClaude = install(captured);
        const client = yield* hostWith(folder, shell(answering(`${captured}:${inherited}`, held)));
        const sessionId = yield* sessionIn(client, folder);
        yield* send(client, sessionId);
        yield* turnRunning(client, sessionId);
        yield* until(() => shellRuns().length === 1);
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
        const { claudeRan, folder, held, inherited, install, release, shell } = yield* standIns();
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
        yield* until(() => claudeRan().length === 1);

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
          yield* standIns();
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
        yield* until(() => (process.env["PATH"] ?? "").startsWith(captured));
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
          yield* standIns();
        yield* hostEnvironment({ PATH: inherited });
        const captured = folderIn(folder, "captured");
        install(captured);
        const client = yield* hostWith(
          folder,
          shell(answering(`${captured}:${inherited}`, `${laterRun} && exec /bin/sleep 600`)),
        );
        yield* until(() => (process.env["PATH"] ?? "").startsWith(captured));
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
        const { claudeRan, folder, inherited, install, shell, shellRuns } = yield* standIns();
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
        yield* until(() => shellRuns().length === 1);
        yield* untilSleepsFor(5000);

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
          yield* standIns();
        yield* hostEnvironment({ PATH: inherited });
        const first = folderIn(folder, "first");
        const fresh = folderIn(folder, "fresh");
        const client = yield* hostWith(
          folder,
          shell(
            `if ${laterRun}; then ${installing(fresh)}; PATH='${fresh}:${first}'; else PATH='${first}'; fi\nexport PATH\neval "$2"`,
          ),
        );
        yield* until(() => (process.env["PATH"] ?? "").startsWith(first));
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
        const { claudeRan, folder, inherited, shell, shellRuns } = yield* standIns();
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
    "ignores what the shell prints around the markers, however much, puts its folders first and none twice, and with the setting off takes each other variable only where the Host has none, an empty one counting as one it has",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns();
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
        yield* client.ChangeBenchSettings({ loginShellEnvironment: false });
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

  it.effect(
    "with the setting off takes each of the other variables the Host has none of, and keeps those it has",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns();
        yield* hostEnvironment({ PATH: inherited, LC_ALL: "de_AT.UTF-8", LC_CTYPE: "" });
        install(inherited);
        const exported =
          "LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8 LC_CTYPE=en_US.UTF-8 SSH_AUTH_SOCK=/tmp/agent.sock; export LANG LC_ALL LC_CTYPE SSH_AUTH_SOCK";
        const client = yield* hostWith(folder, shell(answering(inherited, exported)));
        yield* client.ChangeBenchSettings({ loginShellEnvironment: false });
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
        const { claudeRan, folder, inherited, install, shell } = yield* standIns();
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
        yield* until(() => !isRunning(Number(linesOf(pid)[0])));
      }),
  );

  it.effect(
    "ignores the answer of a shell that failed, and appends the fallback folders to the Host's own PATH as it is",
    () =>
      Effect.gen(function* () {
        const { claudeRan, folder, inherited, install, shell } = yield* standIns();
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
      const { claudeRan, folder, install, shell } = yield* standIns();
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
        const { claudeRan, folder, inherited, install, shell, shellRuns } = yield* standIns();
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
      const { claudeRan, folder, inherited, install, shellRuns } = yield* standIns();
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

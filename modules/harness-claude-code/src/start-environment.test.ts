import type { HostClient } from "@dm-bench/core/client";
import type { SessionId } from "@dm-bench/core/shapes";
import { keepingTheLog, logged } from "@dm-bench/core/test-requests";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { readdirSync, readFileSync, statSync } from "node:fs";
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
  until,
  untilEnded,
  untilSleepsFor,
} from "./test-support/login-shells.ts";
import { stopHostMovingClock } from "./test-support/next-message.ts";
import { isRunning } from "./test-support/processes.ts";

const marksOfAnotherSession = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "AI_AGENT",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_PLUGIN_METRICS_OUTPUT",
  "CODEX_WINDOWS_REGISTERED_CORE",
];

// The Agent SDK writes these two itself on each `claude` it starts (#117).
const marksTheSdkSetsAnew = ["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_AGENT_SDK_VERSION"];

const exporting = (variables: Readonly<Record<string, string>>) =>
  Object.entries(variables)
    .map(([name, value]) => `${name}='${value.replaceAll("'", String.raw`'\''`)}'; export ${name}`)
    .join("\n");

const turnOn = (client: HostClient, sessionId: SessionId, number: number) =>
  Effect.andThen(send(client, sessionId), endedTurn(client, sessionId, number));

const configDirWhereTheHostHas = (hosts: string | undefined) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { claudesVariables, folder, inherited, install, shell } = yield* standIns();
      yield* hostEnvironment({ PATH: inherited, CLAUDE_CONFIG_DIR: hosts });
      install(inherited);
      const client = yield* hostWith(
        folder,
        shell(answering(inherited, exporting({ CLAUDE_CONFIG_DIR: "/the/login/shells/own" }))),
      );
      const sessionId = yield* sessionIn(client, folder);
      yield* turnOn(client, sessionId, 0);
      return claudesVariables().map((variables) => variables.get("CLAUDE_CONFIG_DIR"));
    }),
  );

const hostToStop = Effect.fnUntraced(function* (...on: Parameters<typeof hostWith>) {
  const host = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(host));
  const client = yield* hostWith(...on).pipe(Scope.provide(host));
  return { client, stop: stopHostMovingClock(host) };
});

const answers = () => logged.filter((line) => /The login shell .* answered in/u.test(line)).length;

describe("the environment a process of Claude Code is started with", () => {
  it.effect(
    "is the Host's own with everything the login shell exports laid over it, and the login shell's folders ahead of the Host's",
    () =>
      Effect.gen(function* () {
        const { claudesVariables, folder, inherited, install, shell } = yield* standIns();
        const other = folderIn(folder, "other");
        const captured = folderIn(folder, "captured");
        install(captured);
        yield* hostEnvironment({
          PATH: `${inherited}:${other}`,
          LANG: "de_AT.UTF-8",
          ONLY_THE_HOSTS: "of the Host",
          OF_BOTH: "of the Host",
        });
        // Linux caps one variable at 128 KiB: MAX_ARG_STRLEN, https://man7.org/linux/man-pages/man2/execve.2.html
        const long = Object.fromEntries(
          ["LONG_1", "LONG_2", "LONG_3", "LONG_4"].map((name) => [name, "x".repeat(60_000)]),
        );
        const client = yield* hostWith(
          folder,
          shell(
            answering(
              `${captured}:${other}`,
              exporting({
                HTTPS_PROXY: "http://proxy.example:8080",
                OF_BOTH: "of the shell",
                LANG: "en_GB.UTF-8",
                TWO_LINES: "a=b\nc=d",
                EMPTY: "",
                ...long,
              }),
            ),
          ),
        );
        const sessionId = yield* sessionIn(client, folder);

        yield* turnOn(client, sessionId, 0);

        const [variables] = claudesVariables();
        const names = ["ONLY_THE_HOSTS", "HTTPS_PROXY", "OF_BOTH", "LANG", "TWO_LINES", "EMPTY"];
        assert.deepStrictEqual(
          names.map((name) => [name, variables?.get(name)]),
          [
            ["ONLY_THE_HOSTS", "of the Host"],
            ["HTTPS_PROXY", "http://proxy.example:8080"],
            ["OF_BOTH", "of the shell"],
            ["LANG", "en_GB.UTF-8"],
            ["TWO_LINES", "a=b\nc=d"],
            ["EMPTY", ""],
          ],
        );
        assert.deepStrictEqual(
          Object.keys(long).map((name) => variables?.get(name)?.length),
          [60_000, 60_000, 60_000, 60_000],
        );
        assert.strictEqual(variables?.get("PATH"), `${captured}:${other}:${inherited}`);
      }),
  );

  it.effect("is the same for the process that is asked what it offers and the title call", () =>
    Effect.gen(function* () {
      const { claudesVariables, folder, inherited, install, shell } = yield* standIns();
      yield* hostEnvironment({ PATH: inherited });
      install(inherited);
      const client = yield* hostWith(
        folder,
        shell(answering(inherited, exporting({ HTTPS_PROXY: "http://proxy.example:8080" }))),
        (module) => module,
      );
      const sessionId = yield* sessionIn(client, folder);
      yield* client
        .OpenSessionSettings({ sessionId })
        .pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }));
      yield* until(() => claudesVariables().length === 1);

      yield* send(client, sessionId);
      yield* until(() => claudesVariables().length === 3);

      assert.deepStrictEqual(
        claudesVariables().map((variables) => variables.get("HTTPS_PROXY")),
        Array.from({ length: 3 }, () => "http://proxy.example:8080"),
      );
    }),
  );

  for (const on of [true, false]) {
    it.effect(
      `holds no mark of another agent's session, the Host's own or the login shell's, with the setting ${on ? "on" : "off"}`,
      () =>
        Effect.gen(function* () {
          const { claudesVariables, folder, inherited, install, shell } = yield* standIns();
          const all = [...marksOfAnotherSession, ...marksTheSdkSetsAnew];
          const half = all.filter((_, at) => at % 2 === 0);
          yield* hostEnvironment({
            PATH: inherited,
            ...Object.fromEntries(half.map((name) => [name, "of another session"])),
          });
          install(inherited);
          const client = yield* hostWith(
            folder,
            shell(
              answering(
                inherited,
                exporting(
                  Object.fromEntries(
                    [...all, "ELECTRON_RUN_AS_NODE", "NO_MARK"].map((name) => [
                      name,
                      name === "NO_MARK" ? "of the shell" : "of another session",
                    ]),
                  ),
                ),
              ),
            ),
          );
          yield* client.ChangeBenchSettings({ loginShellEnvironment: on });
          const sessionId = yield* sessionIn(client, folder);

          yield* turnOn(client, sessionId, 0);

          const [variables] = claudesVariables();
          assert.strictEqual(variables?.get("NO_MARK"), on ? "of the shell" : undefined);
          assert.deepStrictEqual(
            [...marksOfAnotherSession, "ELECTRON_RUN_AS_NODE"].filter((name) =>
              variables?.has(name),
            ),
            [],
          );
          assert.notInclude([...(variables?.values() ?? [])], "of another session");
        }),
    );
  }

  it.effect(
    "leaves out the login shell's CLAUDE_CONFIG_DIR, and keeps the Host's own where it has one",
    () =>
      Effect.gen(function* () {
        const withTheHosts = yield* configDirWhereTheHostHas("/the/hosts/own");
        const withoutOne = yield* configDirWhereTheHostHas(undefined);

        assert.deepStrictEqual(withTheHosts, ["/the/hosts/own"]);
        assert.deepStrictEqual(withoutOne, [undefined]);
      }),
  );

  it.effect(
    "follows the setting at each start, also after the Host's restart, while a process that runs is left alone",
    () =>
      Effect.gen(function* () {
        const { claudesVariables, folder, inherited, install, shell } = yield* standIns(
          "while read -r line; do :; done",
        );
        yield* hostEnvironment({ PATH: inherited, OF_BOTH: "of the Host" });
        install(inherited);
        const loginShell = shell(
          answering(inherited, exporting({ OF_BOTH: "of the shell", ONLY_THE_SHELLS: "1" })),
        );
        const handed = () =>
          claudesVariables().map((variables) => [
            variables.get("OF_BOTH"),
            variables.get("ONLY_THE_SHELLS"),
          ]);
        const pids = () => claudesVariables().map((variables) => Number(variables.get("pid")));
        const { client, stop } = yield* hostToStop(folder, loginShell);
        const runsOn = yield* sessionIn(client, folder);
        yield* send(client, runsOn);
        yield* until(() => claudesVariables().length === 1);

        yield* client.ChangeBenchSettings({
          loginShellEnvironment: false,
          continueCutTurns: false,
        });
        const afterwards = yield* sessionIn(client, folder);
        yield* send(client, afterwards);
        yield* until(() => claudesVariables().length === 2);
        const stillRunning = pids().map((pid) => isRunning(pid));
        yield* stop;
        const { client: later } = yield* hostToStop(folder, loginShell);
        yield* send(later, yield* sessionIn(later, folder));
        yield* until(() => claudesVariables().length === 3);

        assert.deepStrictEqual(stillRunning, [true, true]);
        assert.deepStrictEqual(handed(), [
          ["of the shell", "1"],
          ["of the Host", undefined],
          ["of the Host", undefined],
        ]);
      }),
  );
});

describe("the process that is asked for the Slash Commands again", () => {
  it.effect(
    "starts with the environment of the setting as it was last switched, at the first opening of the menu after that",
    () =>
      Effect.gen(function* () {
        const { claudesVariables, folder, inherited, install, shell } = yield* standIns();
        yield* hostEnvironment({ PATH: inherited });
        install(inherited);
        const client = yield* hostWith(
          folder,
          shell(answering(inherited, exporting({ ONLY_THE_SHELLS: "1" }))),
        );
        const sessionId = yield* sessionIn(client, folder);
        yield* client
          .OpenSessionSettings({ sessionId })
          .pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }));
        yield* until(() => claudesVariables().length === 1);

        for (const [switchedBefore, on] of [false, true].entries()) {
          yield* client.ChangeBenchSettings({ loginShellEnvironment: on });
          yield* client.TellSlashMenuOpened({ sessionId });
          yield* until(() => claudesVariables().length === switchedBefore + 2);
        }

        assert.deepStrictEqual(
          claudesVariables().map((variables) => variables.get("ONLY_THE_SHELLS")),
          ["1", undefined, "1"],
        );
      }),
  );
});

const oneTurnAfterAnother = Effect.fnUntraced(function* (
  shellBody: (held: string) => string,
  installed = true,
) {
  logged.length = 0;
  const {
    claudesVariables,
    folder,
    held,
    inherited,
    install,
    numbered,
    release,
    shell,
    shellRuns,
  } = yield* standIns();
  yield* hostEnvironment({ PATH: inherited, FROM_RUN: "the Host" });
  if (installed) {
    install(inherited);
  }
  const { client, stop } = yield* hostToStop(
    folder,
    shell(`${numbered}\nFROM_RUN="run $run"; export FROM_RUN\n${shellBody(held)}\neval "$2"`),
  );
  const sessionId = yield* sessionIn(client, folder);
  let turns = 0;
  return {
    client,
    folder,
    inherited,
    release,
    pathHanded: () => claudesVariables().at(-1)?.get("PATH"),
    stopHost: stop,
    runs: () => shellRuns().length,
    untilAnswers: (times: number) => until(() => answers() === times),
    fromRun: Effect.gen(function* () {
      yield* turnOn(client, sessionId, turns);
      turns += 1;
      return claudesVariables().at(-1)?.get("FROM_RUN");
    }),
  };
});

const untilFirstAnswer = until(() => answers() === 1);

describe("the login shell's answer, kept and renewed", () => {
  it.effect(
    "serves every start at once; from 10 seconds after the shell was asked, a start has it asked anew in the background for the start after",
    () =>
      Effect.gen(function* () {
        const { runs, fromRun, untilAnswers } = yield* oneTurnAfterAnother(() => "");

        const first = yield* fromRun;
        yield* TestClock.adjust(Duration.millis(9999));
        const justBefore = yield* fromRun;
        yield* TestClock.adjust(Duration.millis(1));
        const onceOld = yield* fromRun;
        yield* untilAnswers(2);
        const renewed = yield* fromRun;

        assert.deepStrictEqual(
          [first, justBefore, onceOld, renewed],
          ["run 1", "run 1", "run 1", "run 2"],
        );
        assert.strictEqual(runs(), 2);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "starts while the shell is asked anew ask it no second time, and wait for nothing",
    () =>
      Effect.gen(function* () {
        const { release, runs, fromRun, untilAnswers } = yield* oneTurnAfterAnother(
          (held) => `[ $run = 1 ] || ${held}`,
        );
        yield* fromRun;
        yield* TestClock.adjust("10 seconds");

        const whileAsked = [yield* fromRun, yield* fromRun, yield* fromRun];
        yield* until(() => runs() === 2);
        release();
        yield* untilAnswers(2);
        const renewed = yield* fromRun;

        assert.deepStrictEqual(whileAsked, ["run 1", "run 1", "run 1"]);
        assert.strictEqual(renewed, "run 2");
        assert.strictEqual(runs(), 2);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect("outlives a later run of the shell that fails, and the one after that renews it", () =>
    Effect.gen(function* () {
      const { runs, fromRun, untilAnswers } = yield* oneTurnAfterAnother(
        () => '[ $run = 2 ] && { eval "$2"; exit 3; }',
      );
      yield* fromRun;
      yield* TestClock.adjust("10 seconds");
      yield* fromRun;
      yield* until(() => logged.some((line) => line.includes("failed, as it ended with code 3")));

      const afterTheFailure = yield* fromRun;
      yield* TestClock.adjust("10 seconds");
      yield* fromRun;
      yield* untilAnswers(2);
      const renewed = yield* fromRun;

      assert.deepStrictEqual([afterTheFailure, renewed], ["run 1", "run 3"]);
      assert.strictEqual(runs(), 3);
    }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect("outlives a later run of the shell that gives no answer within 5 seconds", () =>
    Effect.gen(function* () {
      const { fromRun } = yield* oneTurnAfterAnother(() => "[ $run = 1 ] || exec /bin/sleep 600");
      yield* fromRun;
      yield* TestClock.adjust("10 seconds");
      yield* fromRun;
      yield* untilSleepsFor(5000);
      yield* TestClock.adjust("5 seconds");
      yield* until(() => logged.some((line) => line.includes("gave no answer within 5s")));

      const afterwards = yield* fromRun;

      assert.strictEqual(afterwards, "run 1");
    }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "is the Host's own environment while the shell never answered, and the shell's once it did",
    () =>
      Effect.gen(function* () {
        const { fromRun, untilAnswers } = yield* oneTurnAfterAnother(
          () => "[ $run = 1 ] && exit 3",
        );

        const withNone = yield* fromRun;
        yield* TestClock.adjust("10 seconds");
        const whileAsked = yield* fromRun;
        yield* untilAnswers(1);
        const answered = yield* fromRun;

        assert.deepStrictEqual([withNone, whileAsked, answered], ["the Host", "the Host", "run 2"]);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "has its folders from a shell started on the PATH the Host began with, and leaves the Host's own PATH as the first answer made it",
    () =>
      Effect.gen(function* () {
        const { client, fromRun, inherited, pathHanded, untilAnswers } = yield* oneTurnAfterAnother(
          () => 'PATH="/from/run$run:$PATH"; export PATH',
        );
        yield* fromRun;
        yield* TestClock.adjust("10 seconds");
        yield* fromRun;
        yield* untilAnswers(2);

        yield* fromRun;
        const withTheShells = pathHanded();
        yield* client.ChangeBenchSettings({ loginShellEnvironment: false });
        yield* fromRun;
        const theHostsOwn = pathHanded();

        assert.strictEqual(withTheShells, `/from/run2:${inherited}:/from/run1`);
        assert.strictEqual(theHostsOwn, `/from/run1:${inherited}`);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  for (const on of [true, false]) {
    it.effect(
      `a program missing from it is looked for once more in the answer already asked for, with the setting ${on ? "on" : "off"}`,
      () =>
        Effect.gen(function* () {
          const { claudesVariables, folder, inherited, installing, laterRun, shell, shellRuns } =
            yield* standIns();
          logged.length = 0;
          yield* hostEnvironment({ PATH: inherited });
          const fresh = folderIn(folder, "fresh");
          const client = yield* hostWith(
            folder,
            shell(
              `if ${laterRun}; then ${installing(fresh)}; PATH='${fresh}'; fi\nexport PATH\neval "$2"`,
            ),
          );
          yield* client.ChangeBenchSettings({ loginShellEnvironment: on });
          const sessionId = yield* sessionIn(client, folder);
          yield* untilFirstAnswer;
          yield* TestClock.adjust("10 seconds");

          yield* turnOn(client, sessionId, 0);

          assert.deepStrictEqual(
            claudesVariables().map((variables) => variables.get("PATH")),
            [`${fresh}:${inherited}`],
          );
          assert.lengthOf(shellRuns(), 2);
        }).pipe(Effect.provide(keepingTheLog)),
    );
  }

  it.effect("the Host's stop ends a shell asked anew, and what that shell started", () =>
    Effect.gen(function* () {
      const { folder, fromRun, stopHost } = yield* oneTurnAfterAnother(
        () =>
          '[ $run = 1 ] || { /bin/sleep 600 & echo $! >> "$0.pids"; echo $$ >> "$0.pids"; exec /bin/sleep 600; }',
      );
      const pids = () => linesOf(join(folder, "shell.pids")).map(Number);
      yield* fromRun;
      yield* TestClock.adjust("10 seconds");
      yield* fromRun;
      yield* until(() => pids().length === 2);
      const whileAsked = pids().map((pid) => isRunning(pid));

      yield* stopHost;

      assert.deepStrictEqual(whileAsked, [true, true]);
      yield* untilEnded(pids());
    }),
  );

  it.effect("goes into no log and into no file of the Data Folder", () =>
    Effect.gen(function* () {
      const secret = "sk-not-for-the-log";
      const { folder, runs, fromRun, stopHost } = yield* oneTurnAfterAnother(
        () =>
          `TOKEN=${secret}; PATH="/only/the/shells:$PATH"; export TOKEN PATH; echo $TOKEN; echo $TOKEN >&2; [ $run = 1 ] || { eval "$2"; exit 3; }`,
        false,
      );
      yield* fromRun;
      yield* until(() => runs() === 2);
      yield* stopHost;

      const dataFolder = join(folder, "data");
      const files = readdirSync(dataFolder, { recursive: true, encoding: "utf8" })
        .map((name) => join(dataFolder, name))
        .filter((file) => statSync(file).isFile());
      const written = [...logged, ...files.map((file) => readFileSync(file, "latin1"))];

      assert.isAbove(files.length, 0);
      assert.isTrue(logged.some((line) => line.includes("failed, as it ended with code 3")));
      for (const captured of [secret, "/only/the/shells"]) {
        assert.isFalse(written.some((text) => text.includes(captured)));
      }
    }).pipe(Effect.provide(keepingTheLog)),
  );
});

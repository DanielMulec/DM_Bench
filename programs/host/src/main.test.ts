import { connectToHost } from "@dm-bench/core/client";
import { databaseFileName } from "@dm-bench/core/host";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { WholeList } from "@dm-bench/core/shapes";
import type { ListUpdate } from "@dm-bench/core/shapes";
import { Data, Deferred, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { plainTextAnswer, recordedMessage } from "../test-support/modules.ts";

const access = "the-windows-access-for-this-test";
const printedWithin = "20 seconds";
const testsTakeAtMost = 30_000;
const main = join(import.meta.dirname, "main.ts");
const preparedDatabase = join(
  import.meta.dirname,
  "../test-support/prepared-data",
  databaseFileName,
);

const throwawayHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-host-program-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const migrationsIn = (database: string): ReadonlyArray<number> => {
  const opened = new DatabaseSync(database);
  try {
    return opened
      .prepare("SELECT id FROM dm_bench_migrations ORDER BY id")
      .all()
      .map((row) => Number(row["id"]));
  } finally {
    opened.close();
  }
};

class HostExited extends Data.TaggedError("HostExited")<{ readonly message: string }> {}

const standInShell = (home: string) => {
  const shell = join(home, "stand-in-shell");
  writeFileSync(
    shell,
    `#!/bin/sh\necho run >> '${join(home, "login-shell-runs")}'\nexec /bin/sh -c "$2"\n`,
    { mode: 0o755 },
  );
  return shell;
};

const loginShellRuns = (home: string): number => {
  const runs = join(home, "login-shell-runs");
  return existsSync(runs) ? readFileSync(runs, "utf8").split("\n").filter(Boolean).length : 0;
};

const startProgram = Effect.fnUntraced(function* (
  home: string,
  switches: ReadonlyArray<string> = [],
) {
  const env = {
    HOME: home,
    PATH: process.env["PATH"] ?? "",
    SHELL: standInShell(home),
    DM_BENCH_HOST_ACCESS: access,
  };
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(process.execPath, [main, "--port", "0", ...switches], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    ),
    (child) => Effect.sync(() => child.kill("SIGKILL")),
  );
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
    child.once("error", () => resolve(null));
  });
  let output = "";
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  let closed = false;
  const markClosed = () => {
    closed = true;
  };
  child.once("close", markClosed).once("error", markClosed);
  const printed = (pattern: RegExp) =>
    Effect.callback<string, HostExited>((resume) => {
      const off = () => {
        child.stdout.off("data", look);
        child.stderr.off("data", look);
        child.off("close", look);
        child.off("error", look);
      };
      function look() {
        const found = pattern.exec(output)?.[0];
        if (found !== undefined) {
          off();
          resume(Effect.succeed(found));
        } else if (closed) {
          off();
          resume(Effect.fail(new HostExited({ message: `The Host exited: ${output}` })));
        }
      }
      child.stdout.on("data", look);
      child.stderr.on("data", look);
      child.once("close", look).once("error", look);
      look();
      return Effect.sync(off);
    }).pipe(
      Effect.timeoutOrElse({
        duration: printedWithin,
        orElse: () =>
          Effect.fail(
            new HostExited({
              message: `The Host printed no ${pattern} within ${printedWithin}: ${output}`,
            }),
          ),
      }),
      TestClock.withLive,
    );
  const url = yield* printed(/ws:\/\/\S+/u);
  const stop = Effect.andThen(
    Effect.sync(() => child.kill("SIGTERM")),
    Effect.promise(() => exited),
  );
  const endInput = Effect.andThen(
    Effect.sync(() => child.stdin.end()),
    Effect.promise(() => exited),
  );
  return { url, stop, endInput, printed };
});

describe("the Host program", { timeout: testsTakeAtMost }, () => {
  it.effect(
    "starts on ~/.dmbench when no Data Folder is named, answers a Client and stops when told while it is connected",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const { stop, url } = yield* startProgram(home);

        const client = yield* connectToHost({ url, access: Redacted.make(access) });
        const first = yield* Deferred.make<ListUpdate>();
        yield* client.OpenList().pipe(
          Stream.runForEach((update) => Deferred.succeed(first, update)),
          Effect.ignore,
          Effect.forkScoped,
        );
        const listed = yield* Deferred.await(first);
        const described = yield* client.DescribeHost();
        const exitCode = yield* stop;

        assert.deepStrictEqual(listed, new WholeList({ projects: [] }));
        assert.isNotNull(described.harness);
        assert.isTrue(url.startsWith("ws://127.0.0.1:"));
        assert.isTrue(existsSync(join(home, ".dmbench", "dm-bench.sqlite")));
        assert.strictEqual(exitCode, 0);
      }),
  );

  it.effect(
    "started with --stop-when-input-ends, stops when its standard input ends while a Client is connected",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const { endInput, url } = yield* startProgram(home, ["--stop-when-input-ends"]);

        const client = yield* connectToHost({ url, access: Redacted.make(access) });
        yield* client.OpenList().pipe(Stream.runHead);
        const exitCode = yield* endInput;

        assert.strictEqual(exitCode, 0);
      }),
  );

  it.effect(
    "asks the login shell that SHELL names as it starts, and its log says that the shell answered",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const { printed, stop } = yield* startProgram(home);

        const answered = yield* printed(/The login shell .* answered in \d+ ms\./u);
        yield* stop;

        assert.include(answered, join(home, "stand-in-shell"));
        assert.strictEqual(loginShellRuns(home), 1);
      }),
  );

  it.effect(
    "started with --no-modules, registers no Module and still opens a Session of the prepared data",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const dataFolder = join(home, "prepared");
        mkdirSync(dataFolder);
        copyFileSync(preparedDatabase, join(dataFolder, databaseFileName));
        const savedBefore = migrationsIn(join(dataFolder, databaseFileName));
        const { stop, url } = yield* startProgram(home, [
          "--data-folder",
          dataFolder,
          "--no-modules",
        ]);

        const client = yield* connectToHost({ url, access: Redacted.make(access) });
        const described = yield* client.DescribeHost();
        const listed = Option.getOrThrow(yield* client.OpenList().pipe(Stream.runHead));
        const sessionId =
          listed._tag === "WholeList" ? listed.projects[0]?.sessions[0]?.id : undefined;
        assert.isDefined(sessionId);
        const opened = yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
        const exitCode = yield* stop;

        assert.deepStrictEqual(savedBefore, [1, 2, 3, 4, 5]);
        assert.isNull(described.harness);
        assert.strictEqual(loginShellRuns(home), 0);
        const whole = Option.getOrThrow(opened);
        if (whole._tag !== "WholeSession") {
          return assert.fail(`The Session opened with ${whole._tag}`);
        }
        const contents = whole.items.map((item) => item.content);
        assert.deepStrictEqual(
          contents.flatMap((content) => (content._tag === "UserMessage" ? [content.text] : [])),
          [recordedMessage(plainTextAnswer)],
        );
        assert.isTrue(contents.some((content) => content._tag === "AnswerText"));
        assert.strictEqual(exitCode, 0);
      }),
  );
});

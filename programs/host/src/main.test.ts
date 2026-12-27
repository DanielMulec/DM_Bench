import { connectToHost } from "@dm-bench/core/client";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { WholeList } from "@dm-bench/core/shapes";
import type { ListUpdate } from "@dm-bench/core/shapes";
import { Data, Deferred, Effect, FileSystem, Redacted, Stream } from "effect";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const access = "the-windows-access-for-this-test";
const main = join(import.meta.dirname, "main.ts");

const throwawayHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-host-program-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

class HostExited extends Data.TaggedError("HostExited")<{ readonly message: string }> {}

// Starts the Host program as its own process, with a pipe for its standard input, ended
// when the scope closes, and waits for the address it reports.
const startProgram = Effect.fnUntraced(function* (
  home: string,
  switches: ReadonlyArray<string> = [],
) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(process.execPath, [main, "--port", "0", ...switches], {
        env: { HOME: home, PATH: process.env["PATH"] ?? "", DM_BENCH_HOST_ACCESS: access },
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
  const url = yield* Effect.callback<string, HostExited>((resume) => {
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const found = /ws:\/\/\S+/u.exec(output)?.[0];
      if (found !== undefined) {
        resume(Effect.succeed(found));
      }
    });
    void exited.then((code) =>
      resume(Effect.fail(new HostExited({ message: `The Host exited with ${code}: ${output}` }))),
    );
  });
  const stop = Effect.andThen(
    Effect.sync(() => child.kill("SIGTERM")),
    Effect.promise(() => exited),
  );
  const endInput = Effect.andThen(
    Effect.sync(() => child.stdin.end()),
    Effect.promise(() => exited),
  );
  return { url, stop, endInput };
});

describe("the Host program", () => {
  it.effect(
    "starts on ~/.dmbench when no Data Folder is named, answers a Client and stops when told while it is connected",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const { stop, url } = yield* startProgram(home);

        // The Client stays connected, subscribed to the list, while the Host is told to stop.
        const client = yield* connectToHost({ url, access: Redacted.make(access) });
        const first = yield* Deferred.make<ListUpdate>();
        yield* client.OpenList().pipe(
          Stream.runForEach((update) => Deferred.succeed(first, update)),
          Effect.ignore,
          Effect.forkScoped,
        );
        const listed = yield* Deferred.await(first);
        const exitCode = yield* stop;

        assert.deepStrictEqual(listed, new WholeList({ projects: [] }));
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
});

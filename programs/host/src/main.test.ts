import { connectToHost } from "@dm-bench/core/client";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Data, Effect, FileSystem, Redacted } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const access = "the-windows-access-for-this-test";
const main = join(import.meta.dirname, "main.ts");

const throwawayHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-host-program-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

class HostExited extends Data.TaggedError("HostExited")<{ readonly message: string }> {}

// Starts the Host program as its own process and waits for the address it reports.
const startProgram = (home: string) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly child: ChildProcess; readonly url: string }, HostExited>(
      (resume) => {
        const child = spawn(process.execPath, [main, "--port", "0"], {
          env: { HOME: home, PATH: process.env["PATH"] ?? "", DM_BENCH_HOST_ACCESS: access },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          const url = /ws:\/\/\S+/u.exec(output)?.[0];
          if (url !== undefined) {
            resume(Effect.succeed({ child, url }));
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        child.once("exit", (code) =>
          resume(
            Effect.fail(new HostExited({ message: `The Host exited with ${code}: ${output}` })),
          ),
        );
      },
    ),
    ({ child }) => Effect.sync(() => child.kill("SIGKILL")),
  );

const stopped = (child: ChildProcess) =>
  Effect.callback<number | null>((resume) => {
    child.once("exit", (code) => resume(Effect.succeed(code)));
    child.kill("SIGTERM");
  });

describe("the Host program", () => {
  it.effect(
    "starts on ~/.dmbench when no Data Folder is named, answers a Client and stops when told while it is connected",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayHome;
        const { child, url } = yield* startProgram(home);

        // The Client stays connected while the Host is told to stop.
        const client = yield* connectToHost({ url, access: Redacted.make(access) });
        const listed = yield* client.ListProjects();
        const exitCode = yield* stopped(child);

        assert.deepStrictEqual(listed, []);
        assert.isTrue(url.startsWith("ws://127.0.0.1:"));
        assert.isTrue(existsSync(join(home, ".dmbench", "dm-bench.sqlite")));
        assert.strictEqual(exitCode, 0);
      }),
  );
});

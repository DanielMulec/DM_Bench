/**
 * The real Agent SDK as the Claude Code Harness Adapter starts it, on a `claude` of the test's
 * own in a throwaway folder on the search path.
 */
import type { CanUseTool, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { join } from "node:path";

import { agentSdkSearching } from "./agent-sdk.ts";

const folderWithFakeClaude = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-agent-sdk-test-" });
  const claude = join(folder, "claude");
  yield* fs.writeFileString(claude, `#!/bin/sh\necho $$ > "${join(folder, "pid")}"\nexit 0\n`);
  yield* fs.chmod(claude, 0o755);
  return folder;
}).pipe(Effect.provide(NodeFileSystem.layer));

async function* noMessage(): AsyncGenerator<SDKUserMessage> {
  yield* [];
}

const allowEverything: CanUseTool = async (_tool, input) => ({
  behavior: "allow",
  updatedInput: input,
});

const runs = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Settles once the process's warnings given so far have gone out: Node hands each to its
// listeners on the next tick.
const warningsGoneOut = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      process.nextTick(resolve);
    }),
);

describe("the Agent SDK as the Claude Code Harness Adapter starts it", () => {
  it.live(
    "gives no warning that canUseTool is shadowed under bypassPermissions, while every other warning, the Agent SDK's own as the query starts too, still goes out",
    () =>
      Effect.gen(function* () {
        const codes: Array<string | undefined> = [];
        const listener = (warning: Error & { readonly code?: string }) => {
          codes.push(warning.code);
        };
        process.on("warning", listener);
        yield* Effect.addFinalizer(() => Effect.sync(() => process.off("warning", listener)));
        const folder = yield* folderWithFakeClaude;
        const sdk = agentSdkSearching(() => folder);
        // An in-process MCP server in an agent's own servers, for which the Agent SDK warns as
        // the query starts, with a code of its own.
        const inProcessServer = { type: "sdk" as const, name: "in-process", instance: {} };

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* sdk.query({
              prompt: noMessage(),
              options: {
                permissionMode: "bypassPermissions",
                allowDangerouslySkipPermissions: true,
                canUseTool: allowEverything,
                agents: {
                  helper: {
                    description: "A helper.",
                    prompt: "Help.",
                    mcpServers: [{ "in-process": inProcessServer }],
                  },
                },
              },
            });
            process.emitWarning("A warning of the test's own.", { code: "DM_BENCH_TEST_WARNING" });
            yield* warningsGoneOut;
          }),
        );
        yield* warningsGoneOut;
        const fs = yield* Effect.provide(FileSystem.FileSystem, NodeFileSystem.layer);
        const pid = Number((yield* fs.readFileString(join(folder, "pid"))).trim());

        assert.notInclude(codes, "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED");
        assert.include(codes, "CLAUDE_SDK_AGENT_IN_PROCESS_SERVER");
        assert.include(codes, "DM_BENCH_TEST_WARNING");
        // The query's scope closed once the fake Claude Code had ended.
        assert.isAbove(pid, 0);
        assert.isFalse(runs(pid));
        // Only the start of the query passes it over: a warning of that code given later goes
        // out.
        process.emitWarning("canUseTool is shadowed.", {
          code: "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED",
        });
        yield* warningsGoneOut;
        assert.include(codes, "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED");
      }),
  );

  it.live(
    "a query tells that the `claude` on the search path was replaced, by a link pointed to a new file or the file written anew, and not while it cannot be read",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-agent-sdk-test-" });
        const versions = join(folder, "versions");
        yield* fs.makeDirectory(versions);
        const install = Effect.fnUntraced(function* (version: string) {
          const program = join(versions, version);
          yield* fs.writeFileString(program, `#!/bin/sh\n# ${version}\nexit 0\n`);
          yield* fs.chmod(program, 0o755);
          return program;
        });
        const claude = join(folder, "claude");
        yield* fs.symlink(yield* install("1.0.0"), claude);
        const sdk = agentSdkSearching(() => folder);

        const seen = yield* Effect.scoped(
          Effect.gen(function* () {
            const running = yield* sdk.query({ prompt: noMessage(), options: {} });
            const asStarted = yield* running.programReplaced;
            yield* fs.remove(claude);
            yield* fs.symlink(yield* install("2.0.0"), claude);
            const linkedAnew = yield* running.programReplaced;
            yield* fs.remove(claude);
            const missing = yield* running.programReplaced;
            yield* fs.symlink(join(versions, "1.0.0"), claude);
            const linkedBack = yield* running.programReplaced;
            yield* fs.writeFileString(
              join(versions, "1.0.0"),
              "#!/bin/sh\n# 1.0.1, written anew\nexit 0\n",
            );
            const writtenAnew = yield* running.programReplaced;
            return { asStarted, linkedAnew, missing, linkedBack, writtenAnew };
          }),
        );

        assert.deepStrictEqual(seen, {
          asStarted: false,
          linkedAnew: true,
          missing: false,
          linkedBack: false,
          writtenAnew: true,
        });
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.live(
    "a call that sets a Model on a query whose Claude Code has ended fails as the query closed, not as Claude Code's refusal",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-agent-sdk-test-" });
        const claude = join(folder, "claude");
        yield* fs.writeFileString(claude, "#!/bin/sh\nsleep 1\nexit 0\n");
        yield* fs.chmod(claude, 0o755);
        const sdk = agentSdkSearching(() => folder);

        const failure = yield* Effect.scoped(
          Effect.gen(function* () {
            const running = yield* sdk.query({ prompt: noMessage(), options: {} });
            return yield* Effect.flip(running.setModel("sonnet"));
          }),
        );

        assert.strictEqual(failure._tag, "AgentQueryClosed");
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

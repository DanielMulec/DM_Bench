import type { CanUseTool, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AdapterHost } from "@dm-bench/core/host";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { join } from "node:path";

import { agentSdkOn, agentSdkSearching } from "./agent-sdk.ts";
import { isRunning } from "./test-support/processes.ts";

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
        assert.isAbove(pid, 0);
        assert.isFalse(isRunning(pid));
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

  it.live(
    "tells of a query by their names alone which variables about a sign-in Claude Code was started with, with a provider's switch only where it is on, a credential's only where it holds anything and the base URL's only where it is not Anthropic's own",
    () =>
      Effect.gen(function* () {
        const folder = yield* folderWithFakeClaude;
        const signInVariablesOf = (environment: Readonly<Record<string, string>>) => {
          const host: AdapterHost = {
            startEnvironment: () => Effect.succeed({ PATH: folder, ...environment }),
            environmentMark: () => ({ capturesBegun: 0 }),
            refreshEnvironment: () => Effect.void,
          };
          return Effect.scoped(
            Effect.map(agentSdkOn(host).query({ prompt: noMessage(), options: {} }), (running) =>
              [...running.signInVariables].toSorted(),
            ),
          );
        };

        const set = yield* signInVariablesOf({
          ANTHROPIC_API_KEY: "a-key",
          ANTHROPIC_AUTH_TOKEN: "a-token",
          ANTHROPIC_BASE_URL: "https://gateway.example",
          CLAUDE_CODE_OAUTH_TOKEN: "another-token",
          CLAUDE_CODE_USE_BEDROCK: "1",
          CLAUDE_CODE_USE_VERTEX: "true",
          CLAUDE_CONFIG_DIR: folder,
        });
        const notSet = yield* signInVariablesOf({
          ANTHROPIC_API_KEY: "",
          ANTHROPIC_BASE_URL: "",
          CLAUDE_CODE_USE_BEDROCK: "0",
          CLAUDE_CODE_USE_FOUNDRY: " False ",
          CLAUDE_CODE_USE_VERTEX: "",
        });
        const addressed = yield* Effect.forEach(
          [
            "https://api.anthropic.com",
            "https://api.anthropic.com/",
            "https://api.anthropic.com:443/",
            " https://API.Anthropic.com ",
            "  ",
            "https://gateway.example",
            "https://api.anthropic.com.gateway.example",
            "https://api.anthropic.com:8443/",
            "https://api.anthropic.com/v1",
            "http://api.anthropic.com",
            "api.anthropic.com",
          ],
          (address) =>
            Effect.map(
              signInVariablesOf({ ANTHROPIC_BASE_URL: address }),
              (names) => [address, names] as const,
            ),
        );

        assert.deepStrictEqual(set, [
          "ANTHROPIC_API_KEY",
          "ANTHROPIC_AUTH_TOKEN",
          "ANTHROPIC_BASE_URL",
          "CLAUDE_CODE_OAUTH_TOKEN",
          "CLAUDE_CODE_USE_BEDROCK",
          "CLAUDE_CODE_USE_VERTEX",
        ]);
        assert.deepStrictEqual(notSet, []);
        assert.deepStrictEqual(addressed, [
          ["https://api.anthropic.com", []],
          ["https://api.anthropic.com/", []],
          ["https://api.anthropic.com:443/", []],
          [" https://API.Anthropic.com ", []],
          ["  ", []],
          ["https://gateway.example", ["ANTHROPIC_BASE_URL"]],
          ["https://api.anthropic.com.gateway.example", ["ANTHROPIC_BASE_URL"]],
          ["https://api.anthropic.com:8443/", ["ANTHROPIC_BASE_URL"]],
          ["https://api.anthropic.com/v1", ["ANTHROPIC_BASE_URL"]],
          ["http://api.anthropic.com", ["ANTHROPIC_BASE_URL"]],
          ["api.anthropic.com", ["ANTHROPIC_BASE_URL"]],
        ]);
      }),
  );
});

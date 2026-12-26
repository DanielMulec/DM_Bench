/**
 * The Agent SDK for TypeScript as the Claude Code Harness Adapter uses it: one call that
 * starts Claude Code with a prompt and streams the messages it delivers. The tests feed
 * recorded messages in at this boundary, so that the rest of the Harness Adapter runs as it
 * does with the real Claude Code.
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Data, Effect, Stream } from "effect";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/** The Agent SDK or Claude Code failed, in its own words. */
export class AgentSdkFailed extends Data.TaggedError("AgentSdkFailed")<{
  readonly message: string;
}> {}

export interface QueryParams {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  /** The options of the query; which Claude Code runs is the Agent SDK's to find. */
  readonly options: Omit<Options, "pathToClaudeCodeExecutable">;
}

export interface AgentSdk {
  /** Starts Claude Code and streams its messages; ending the stream ends Claude Code. */
  readonly query: (params: QueryParams) => Stream.Stream<SDKMessage, AgentSdkFailed>;
}

const failed = (cause: unknown) =>
  new AgentSdkFailed({ message: cause instanceof Error ? cause.message : String(cause) });

const isExecutable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The user's installed `claude`, as found on the PATH; never the copy the SDK bundles. */
const installedClaude = Effect.suspend(() => {
  const found = (process.env["PATH"] ?? "")
    .split(delimiter)
    .filter((folder) => folder.length > 0)
    .map((folder) => join(folder, "claude"))
    .find(isExecutable);
  return found === undefined
    ? Effect.fail(new AgentSdkFailed({ message: "Claude Code's `claude` is not on the PATH." }))
    : Effect.succeed(found);
});

/** The real Agent SDK, on the user's installed Claude Code. */
export const agentSdk: AgentSdk = {
  query: (params) =>
    Stream.unwrap(
      Effect.map(
        Effect.acquireRelease(
          Effect.flatMap(installedClaude, (executable) =>
            Effect.try({
              try: () =>
                query({
                  prompt: params.prompt,
                  options: { ...params.options, pathToClaudeCodeExecutable: executable },
                }),
              catch: failed,
            }),
          ),
          (running) => Effect.sync(() => running.close()),
        ),
        (running) => Stream.fromAsyncIterable(running, failed),
      ),
    ),
};

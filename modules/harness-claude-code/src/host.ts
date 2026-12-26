/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type { CanUseTool, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  HarnessAdapter,
  HarnessReport,
  HostModule,
  TurnInput,
  TurnStart,
} from "@dm-bench/core/host";
import { Deferred, Duration, Effect, Stream } from "effect";
import type { UUID } from "node:crypto";

import { agentSdk } from "./agent-sdk.ts";
import type { AgentSdk } from "./agent-sdk.ts";
import { Translation } from "./translation.ts";

export type { AgentSdk } from "./agent-sdk.ts";
export { agentSdk } from "./agent-sdk.ts";

/** The name the interface shows for this Harness. */
export const harnessName = "Claude Code";

// The text with which every request of Claude Code is answered no.
const refusal = "DM Bench cannot ask the user yet, so it answers no to this request.";

// The one place that answers what Claude Code asks about, a question to the user and a plan
// approval included: until DM Bench can ask the user, the answer is no, and the tool call
// closes as refused.
const answerRequests =
  (translation: Translation): CanUseTool =>
  async (_tool, _input, { toolUseID }) => {
    translation.refused(toolUseID);
    return { behavior: "deny", message: refusal };
  };

const isUuid = (id: string): id is UUID =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

// The prompt Claude Code reads: the one message, kept open until the Turn has ended. Claude
// Code takes a message's id only in the form of a UUID, which is what a Client makes.
const promptOf = (start: TurnStart) => {
  const { promise: ended, resolve: end } = Promise.withResolvers<void>();
  const id = start.message.id;
  const message: SDKUserMessage = {
    type: "user",
    message: { role: "user", content: start.message.text },
    parent_tool_use_id: null,
    ...(isUuid(id) ? { uuid: id } : null),
  };
  async function* prompt() {
    yield message;
    await ended;
  }
  return { prompt: prompt(), end };
};

const failedTurn = (message: string): Stream.Stream<HarnessReport> =>
  Stream.make({ _tag: "TurnEnded", reason: "failed", message, usage: null });

/**
 * How long Claude Code is given to end a Turn the user stopped; after it, the Turn ends as
 * interrupted all the same, and its end ends Claude Code's process.
 */
export const stopLimit = Duration.seconds(5);

const interruptedTurn: HarnessReport = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  usage: null,
};

// A Turn on a Harness Conversation that Claude Code already has resumes it where DM Bench saw
// it last, so that what came after, such as a cut answer, is left behind.
const resumeOptions = (start: TurnStart) =>
  start.resume === null
    ? null
    : {
        resume: start.resume.conversationId,
        ...(start.resume.resumeAt === null ? null : { resumeSessionAt: start.resume.resumeAt }),
      };

const runTurn =
  (sdk: AgentSdk) =>
  (start: TurnStart, inputs: Stream.Stream<TurnInput>): Stream.Stream<HarnessReport> =>
    Stream.suspend(() => {
      const { end, prompt } = promptOf(start);
      const translation = new Translation(start.message.id, start.resume !== null);
      return Stream.unwrap(
        Effect.gen(function* () {
          // The user's stop, the only input so far, taken from the Turn's start on, also
          // while Claude Code is still starting.
          const stop = yield* Deferred.make<void>();
          yield* inputs.pipe(
            Stream.take(1),
            Stream.runForEach(() =>
              Effect.andThen(
                Effect.sync(() => translation.stopped()),
                Deferred.succeed(stop, undefined),
              ),
            ),
            Effect.forkScoped,
          );
          // When Claude Code has not ended the Turn within the limit of the stop, the Turn
          // ends as interrupted all the same.
          const deadline = Stream.fromEffect(
            Deferred.await(stop).pipe(
              Effect.andThen(Effect.sleep(stopLimit)),
              Effect.as(interruptedTurn),
            ),
          );
          return Stream.merge(claudeCodeTurn(sdk, start, prompt, translation, stop), deadline, {
            haltStrategy: "left",
          });
        }),
      ).pipe(Stream.ensuring(Effect.sync(() => end())));
    });

// Claude Code's Turn: its messages, translated. A stop interrupts it, so that Claude Code
// keeps in its conversation that the user stopped it, and the result that follows ends the
// Turn as interrupted; so do messages that end without a result after a stop.
const claudeCodeTurn = (
  sdk: AgentSdk,
  start: TurnStart,
  prompt: AsyncIterable<SDKUserMessage>,
  translation: Translation,
  stop: Deferred.Deferred<void>,
): Stream.Stream<HarnessReport> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const running = yield* sdk.query({
        prompt,
        options: {
          cwd: start.workingFolder,
          ...resumeOptions(start),
          permissionMode: "default",
          canUseTool: answerRequests(translation),
          includePartialMessages: true,
          // A subagent's text and thinking too, not only its tool calls.
          forwardSubagentText: true,
          // Claude Code sends the user's message back under the id it was handed in under.
          extraArgs: { "replay-user-messages": null },
        },
      });
      yield* Deferred.await(stop).pipe(
        Effect.andThen(running.interrupt),
        Effect.catch((error) =>
          Effect.logWarning("Claude Code could not be interrupted.", error.message),
        ),
        Effect.forkScoped,
      );
      return running.messages.pipe(
        Stream.flatMap((message) => Stream.fromIterable(translation.read(message))),
        Stream.catch((error) =>
          translation.isStopped
            ? Stream.fromEffectDrain(
                Effect.logWarning("Claude Code failed after the user stopped it.", error.message),
              )
            : failedTurn(error.message),
        ),
        Stream.concat(
          Stream.suspend(() =>
            translation.isStopped ? Stream.make(interruptedTurn) : Stream.empty,
          ),
        ),
      );
    }),
  ).pipe(Stream.catch((error) => failedTurn(error.message)));

export interface ClaudeCodeOptions {
  /** Where the Agent SDK's messages come from: the real Agent SDK unless named. */
  readonly sdk?: AgentSdk;
}

/** The Claude Code Harness Adapter, a Module that fills the Host's Slot for a Harness Adapter. */
export const claudeCodeAdapter = (options: ClaudeCodeOptions = {}): HostModule => {
  const harnessAdapter: HarnessAdapter = {
    name: harnessName,
    runTurn: runTurn(options.sdk ?? agentSdk),
  };
  return { id: "claude-code", harnessAdapter };
};

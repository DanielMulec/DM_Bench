/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type { CanUseTool, PermissionResult, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  HarnessAdapter,
  HarnessReport,
  HostModule,
  TurnInput,
  TurnStart,
} from "@dm-bench/core/host";
import { HarnessMissing, PermissionAnswer } from "@dm-bench/core/shapes";
import type { RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Queue, Schema, Stream } from "effect";
import type { UUID } from "node:crypto";

import { agentSdk } from "./agent-sdk.ts";
import type { AgentSdk, AgentSdkFailed, ClaudeMissing } from "./agent-sdk.ts";
import { modeOptions, permissionModes } from "./modes.ts";
import { Translation } from "./translation.ts";

export type { AgentSdk } from "./agent-sdk.ts";
export { agentSdk, agentSdkSearching } from "./agent-sdk.ts";

/** The name the interface shows for this Harness. */
export const harnessName = "Claude Code";

/** The command that installs Claude Code, from its own documentation; DM Bench never runs it. */
export const installCommand = "curl -fsSL https://claude.ai/install.sh | bash";

/** The command that signs Claude Code in; DM Bench never runs it. */
export const signInCommand = "claude auth login";

/** Claude Code's setting for how many days it keeps its conversations; DM Bench never changes it. */
export const conversationRetentionSetting = "cleanupPeriodDays";

// The text with which a question to the user and a plan approval are answered no.
const refusal = "DM Bench cannot ask the user yet, so it answers no to this request.";

// Claude Code's tools for a question to the user and for presenting a plan for approval,
// which DM Bench cannot ask the user yet.
const answeredNo: ReadonlySet<string> = new Set(["AskUserQuestion", "ExitPlanMode"]);

// What Claude Code is told when the user denies a tool call.
const denial = (words: string | null): string =>
  words === null
    ? "The user denied this tool call."
    : `The user denied this tool call and said: ${words}`;

// What Claude Code is answered on a request it no longer waits for.
const withdrawn = "The request was withdrawn before the user answered.";

/**
 * The Harness Requests of a Turn that wait for the user's answer, by the id of their Session
 * Item. A request whose wait Claude Code gave up takes no answer, and after the user's stop
 * or the Turn's end none does.
 */
class WaitingRequests {
  readonly #waiting = new Map<SessionItemId, (answer: PermissionAnswer | null) => void>();
  readonly #ended = Promise.withResolvers<void>();
  #answerable = true;
  #over = false;

  /** The user's answer, or null when Claude Code no longer waits for one. */
  wait(id: SessionItemId, signal: AbortSignal): Promise<PermissionAnswer | null> {
    const { promise, resolve } = Promise.withResolvers<PermissionAnswer | null>();
    // A second wait under the same id gives up the first.
    this.#waiting.get(id)?.(null);
    const settle = (answer: PermissionAnswer | null) => {
      if (this.#waiting.get(id) === settle) {
        this.#waiting.delete(id);
      }
      signal.removeEventListener("abort", onAbort);
      resolve(answer);
    };
    const onAbort = () => settle(null);
    if (signal.aborted || this.#over) {
      settle(null);
      return promise;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    this.#waiting.set(id, settle);
    return promise;
  }

  /**
   * Whether `ready` came before Claude Code gave up its ask and before the Turn ended; true
   * or false, it waits no longer than either.
   */
  async until(ready: Promise<void>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.#over) {
      return false;
    }
    const { promise: aborted, resolve: abort } = Promise.withResolvers<boolean>();
    const onAbort = () => abort(false);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([
        ready.then(() => !signal.aborted && !this.#over),
        aborted,
        this.#ended.promise.then(() => false),
      ]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Hands the user's answer to the request; an answer a permission does not offer is passed over. */
  answer(id: SessionItemId, answer: RequestAnswer): void {
    if (this.#answerable && isPermissionAnswer(answer)) {
      this.#waiting.get(id)?.(answer);
    }
  }

  /** Takes no answer from now on, as when the user stopped the Turn. */
  stopAnswering(): void {
    this.#answerable = false;
  }

  /** Ends every wait, as the Turn ends. */
  abandonAll(): void {
    this.#over = true;
    this.#answerable = false;
    this.#ended.resolve();
    for (const settle of this.#waiting.values()) {
      settle(null);
    }
  }
}

const isPermissionAnswer = Schema.is(PermissionAnswer);

// The one place that answers what Claude Code asks about: each ask about a tool is a Harness
// Request that waits for the user's answer, reported as it opens and as it closes. It opens
// once Claude Code's message with the tool call has been read, which tells the request's
// Harness Conversation and subagent. A question to the user and a plan approval are answered
// no, and their tool calls close as refused.
const answerRequests =
  (
    translation: Translation,
    waiting: WaitingRequests,
    report: (report: HarnessReport) => void,
  ): CanUseTool =>
  async (tool, input, { blockedPath, decisionReason, requestId, signal, title, toolUseID }) => {
    if (answeredNo.has(tool)) {
      translation.refused(toolUseID);
      return { behavior: "deny", message: refusal };
    }
    if (!(await waiting.until(translation.toolCallRead(toolUseID), signal))) {
      return resultOf(null);
    }
    const opened = translation.requestOpened({
      tool,
      input,
      toolUseID,
      requestId,
      title,
      decisionReason,
      blockedPath,
    });
    report(opened);
    const answer = await waiting.wait(opened.id, signal);
    const closed = translation.requestClosed(toolUseID, answer);
    if (closed !== undefined) {
      report(closed);
    }
    return resultOf(answer);
  };

const resultOf = (answer: PermissionAnswer | null): PermissionResult => {
  if (answer === null) {
    return { behavior: "deny", message: withdrawn };
  }
  return answer._tag === "Allow"
    ? { behavior: "allow" }
    : { behavior: "deny", message: denial(answer.words) };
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
  Stream.make({ _tag: "TurnEnded", reason: "failed", message, stopReason: null, usage: null });

// A Turn that could not start: Claude Code is missing, which the Harness Adapter found out
// itself, so the Turn's end holds no words of Claude Code's and the diagnosis goes to the
// log; or Claude Code failed to start, in its own words.
const notStarted = (error: AgentSdkFailed | ClaudeMissing): Stream.Stream<HarnessReport> =>
  error._tag === "AgentSdkFailed"
    ? failedTurn(error.message)
    : Stream.fromEffect(
        Effect.as(Effect.logWarning("No `claude` is on the PATH.", { searched: error.searched }), {
          _tag: "TurnEnded",
          reason: "failed",
          message: null,
          stopReason: new HarnessMissing({}),
          usage: null,
        } satisfies HarnessReport),
      );

/**
 * How long Claude Code is given to end a Turn the user stopped; after it, the Turn ends as
 * interrupted all the same, and its end ends Claude Code's process.
 */
export const stopLimit = Duration.seconds(5);

const interruptedTurn: HarnessReport = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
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
      const waiting = new WaitingRequests();
      return Stream.unwrap(
        Effect.gen(function* () {
          // The user's inputs, taken from the Turn's start on, also while Claude Code is
          // still starting: a stop, and the answers to the Turn's Harness Requests.
          const stop = yield* Deferred.make<void>();
          yield* inputs.pipe(
            Stream.runForEach((input) => {
              switch (input._tag) {
                case "StopTurn":
                  return Effect.andThen(
                    Effect.sync(() => {
                      translation.stopped();
                      waiting.stopAnswering();
                    }),
                    Deferred.succeed(stop, undefined),
                  );
                case "AnswerRequest":
                  return Effect.sync(() => waiting.answer(input.request, input.answer));
              }
            }),
            Effect.forkScoped,
          );
          // The requests' reports, which come from Claude Code's asks beside its messages.
          const requests = yield* Queue.unbounded<HarnessReport>();
          const canUseTool = answerRequests(translation, waiting, (report) => {
            Queue.offerUnsafe(requests, report);
          });
          // When Claude Code has not ended the Turn within the limit of the stop, the Turn
          // ends as interrupted all the same.
          const deadline = Stream.fromEffect(
            Deferred.await(stop).pipe(
              Effect.andThen(Effect.sleep(stopLimit)),
              Effect.as(interruptedTurn),
            ),
          );
          const turn = claudeCodeTurn(sdk, start, prompt, translation, {
            canUseTool,
            requests: Stream.fromQueue(requests),
            stop,
          });
          return Stream.merge(turn, deadline, { haltStrategy: "left" });
        }),
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            waiting.abandonAll();
            end();
          }),
        ),
      );
    });

interface TurnControls {
  /** Answers Claude Code's asks about a tool. */
  readonly canUseTool: CanUseTool;
  /** The reports of the Turn's Harness Requests, as they open and close. */
  readonly requests: Stream.Stream<HarnessReport>;
  /** The user's stop. */
  readonly stop: Deferred.Deferred<void>;
}

// Claude Code's Turn: its messages, translated. A stop interrupts it, so that Claude Code
// keeps in its conversation that the user stopped it, and the result that follows ends the
// Turn as interrupted; so do messages that end without a result after a stop.
const claudeCodeTurn = (
  sdk: AgentSdk,
  start: TurnStart,
  prompt: AsyncIterable<SDKUserMessage>,
  translation: Translation,
  { canUseTool, requests, stop }: TurnControls,
): Stream.Stream<HarnessReport> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const running = yield* sdk.query({
        prompt,
        options: {
          cwd: start.workingFolder,
          ...resumeOptions(start),
          ...modeOptions(start),
          canUseTool,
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
        Stream.merge(requests, { haltStrategy: "left" }),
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
  ).pipe(Stream.catch(notStarted));

export interface ClaudeCodeOptions {
  /** Where the Agent SDK's messages come from: the real Agent SDK unless named. */
  readonly sdk?: AgentSdk;
}

/** The Claude Code Harness Adapter, a Module that fills the Host's Slot for a Harness Adapter. */
export const claudeCodeAdapter = (options: ClaudeCodeOptions = {}): HostModule => {
  const harnessAdapter: HarnessAdapter = {
    name: harnessName,
    installCommand,
    signInCommand,
    conversationRetentionSetting,
    permissionModes,
    plan: true,
    runTurn: runTurn(options.sdk ?? agentSdk),
  };
  return { id: "claude-code", harnessAdapter };
};

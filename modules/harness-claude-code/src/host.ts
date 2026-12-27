/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type { CanUseTool, PermissionResult, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  ConversationNaming,
  ConversationNotNamed,
  HarnessAdapter,
  HarnessReport,
  HostModule,
  OptionsAnswer,
  TitleAsked,
  TitleNotMade,
  TurnInput,
  TurnStart,
} from "@dm-bench/core/host";
import { HarnessMissing, takesKindOf } from "@dm-bench/core/shapes";
import type { QuestionAnswer, RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Option, Queue, Schema, Stream } from "effect";
import { homedir } from "node:os";

import { agentSdk } from "./agent-sdk.ts";
import type {
  AgentQuery,
  AgentSdk,
  AgentSdkFailed,
  ClaudeMissing,
  OnceParams,
} from "./agent-sdk.ts";
import { claudeCodeMode, modeOptions, permissionModes } from "./modes.ts";
import { optionsAnswerOf, pickedOptions } from "./options.ts";
import { promptOf } from "./prompt.ts";
import { refusesPlace } from "./resume-position.ts";
import { Translation } from "./translation.ts";
import type { AskedRequest } from "./translation.ts";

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

// What Claude Code is told when the user denies a tool call.
const denial = (words: string | null): string =>
  words === null
    ? "The user denied this tool call."
    : `The user denied this tool call and said: ${words}`;

// What Claude Code is told when the user asks it to keep planning instead of carrying out its
// plan.
const keepPlanning = (words: string | null): string =>
  words === null
    ? "The user wants you to keep planning and not carry out this plan yet."
    : `The user wants you to keep planning and not carry out this plan yet, and said: ${words}`;

// What Claude Code is answered on a request it no longer waits for.
const withdrawn = "The request was withdrawn before the user answered.";

/**
 * The Harness Requests of a Turn that wait for the user's answer, by the id of their Session
 * Item, each with the answers it offers. A request whose wait Claude Code gave up takes no
 * answer, and after the user's stop or the Turn's end none does.
 */
class WaitingRequests {
  readonly #waiting = new Map<
    SessionItemId,
    {
      readonly offers: (answer: RequestAnswer) => boolean;
      readonly settle: (answer: RequestAnswer | null) => void;
    }
  >();
  readonly #ended = Promise.withResolvers<void>();
  #answerable = true;
  #over = false;

  /** The user's answer, one the request offers, or null when Claude Code no longer waits for one. */
  wait(
    id: SessionItemId,
    offers: (answer: RequestAnswer) => boolean,
    signal: AbortSignal,
  ): Promise<RequestAnswer | null> {
    const { promise, resolve } = Promise.withResolvers<RequestAnswer | null>();
    // A second wait under the same id gives up the first.
    this.#waiting.get(id)?.settle(null);
    const settle = (answer: RequestAnswer | null) => {
      if (this.#waiting.get(id)?.settle === settle) {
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
    this.#waiting.set(id, { offers, settle });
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

  /** Whether the request waits and takes the answer, which it offers. */
  takes(id: SessionItemId, answer: RequestAnswer): boolean {
    return this.#answerable && this.#waiting.get(id)?.offers(answer) === true;
  }

  /** Hands the user's answer to the request; an answer it does not take is passed over. */
  answer(id: SessionItemId, answer: RequestAnswer): void {
    if (this.takes(id, answer)) {
      this.#waiting.get(id)?.settle(answer);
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
    for (const { settle } of this.#waiting.values()) {
      settle(null);
    }
  }
}

// The one place that answers what Claude Code asks about: each ask about a tool is a Harness
// Request that waits for the user's answer, reported as it opens and as it closes. It opens
// once Claude Code's message with the tool call has been read, which tells the request's
// Harness Conversation and subagent.
const answerRequests =
  (
    translation: Translation,
    waiting: WaitingRequests,
    report: (report: HarnessReport) => void,
  ): CanUseTool =>
  async (tool, input, { blockedPath, decisionReason, requestId, signal, title, toolUseID }) => {
    if (!(await waiting.until(translation.toolCallRead(toolUseID), signal))) {
      return withdrawnResult;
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
    report(opened.item);
    const answer = await waiting.wait(
      opened.item.id,
      (given) => takesKindOf(opened.request, given),
      signal,
    );
    const closed = translation.requestClosed(toolUseID, answer);
    if (closed !== undefined) {
      report(closed);
    }
    return answer === null ? withdrawnResult : resultOf(opened.request, input, answer);
  };

const withdrawnResult: PermissionResult = { behavior: "deny", message: withdrawn };

// One answer to a question as Claude Code takes it: the labels picked, or the user's text.
const answerTextOf = (answer: QuestionAnswer): string =>
  answer._tag === "OwnAnswer" ? answer.text : answer.labels.join(", ");

// What Claude Code is answered on the user's answer. An Allow runs the tool with the input
// Claude Code gave, and an approved plan too, once Claude Code was set to the Session's
// Permission Mode; the answers to a question go back with the question's own input, under
// the text of each question.
const resultOf = (
  request: AskedRequest,
  input: Parameters<CanUseTool>[1],
  answer: RequestAnswer,
): PermissionResult => {
  switch (answer._tag) {
    case "Allow":
    case "Approve":
      return { behavior: "allow" };
    case "Deny":
      return { behavior: "deny", message: denial(answer.words) };
    case "KeepPlanning":
      return { behavior: "deny", message: keepPlanning(answer.words) };
    case "QuestionAnswers": {
      const questions = request._tag === "Question" ? request.questions : [];
      const answers = Object.fromEntries(
        questions.flatMap((question, index) => {
          const given = answer.answers[index];
          return given === undefined ? [] : [[question.text, answerTextOf(given)] as const];
        }),
      );
      return { behavior: "allow", updatedInput: { ...input, answers } };
    }
  }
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

/**
 * How long Claude Code is given for its start-up answer when it is asked without a message;
 * after it, Claude Code is ended as a Turn's is, and no Harness Option is declared.
 */
export const startUpLimit = Duration.seconds(30);

// What Claude Code can be set to, from a start-up answer it gives without a message; null
// when Claude Code is missing, fails or does not answer within the limit, with the reason in
// the log.
const askOptions = (sdk: AgentSdk): Effect.Effect<OptionsAnswer | null> =>
  sdk.startUp.pipe(
    Effect.timeoutOption(startUpLimit),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.as(
            Effect.logWarning("Claude Code gave no start-up answer within the limit."),
            null,
          ),
        onSome: (answer) => Effect.succeed(optionsAnswerOf(answer)),
      }),
    ),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning(
          "Claude Code gave no start-up answer.",
          error._tag === "ClaudeMissing" ? { searched: error.searched } : error.message,
        ),
        null,
      ),
    ),
  );

// The Turn's own start-up answer, which replaces what the Host kept, reported once, before the
// reports of the first message Claude Code delivers after it, and so before the Turn's end. A
// Turn whose Claude Code gives none, as one that does not start, leaves the kept one as it is.
const withStartUp = (running: AgentQuery) => {
  let told = false;
  return (reports: ReadonlyArray<HarnessReport>): Stream.Stream<HarnessReport> =>
    Stream.unwrap(
      Effect.map(running.startUpAnswer, (answer) => {
        if (told || Option.isNone(answer)) {
          return Stream.fromIterable(reports);
        }
        told = true;
        const answered: HarnessReport = {
          _tag: "OptionsAnswered",
          answer: optionsAnswerOf(answer.value),
        };
        return Stream.fromIterable([answered, ...reports]);
      }),
    );
};

const interruptedTurn: HarnessReport = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
  usage: null,
};

// A Turn on a Harness Conversation that Claude Code already has resumes it where DM Bench saw
// it last, so that what came after, such as a cut answer, is left behind. A Turn that starts
// one gives it the Session's title, so that Claude Code makes no title of its own.
const conversationOptions = (start: TurnStart) =>
  start.resume === null
    ? start.title === null
      ? null
      : { title: start.title }
    : {
        resume: start.resume.conversationId,
        ...(start.resume.resumeAt === null ? null : { resumeSessionAt: start.resume.resumeAt }),
      };

const runTurn =
  (sdk: AgentSdk) =>
  (start: TurnStart, inputs: Stream.Stream<TurnInput>): Stream.Stream<HarnessReport> =>
    Stream.suspend(() => {
      const { end, handIn, read } = promptOf(start.message);
      const translation = new Translation(start.message.id, start.resume !== null);
      const waiting = new WaitingRequests();
      return Stream.unwrap(
        Effect.gen(function* () {
          // The user's inputs, taken from the Turn's start on, also while Claude Code is
          // still starting: a further message, a stop, and the answers to the Turn's Harness
          // Requests.
          const stop = yield* Deferred.make<void>();
          const started = yield* Deferred.make<AgentQuery>();
          yield* inputs.pipe(
            Stream.runForEach((input) => {
              switch (input._tag) {
                // Handed to Claude Code as it comes, which takes it at its next step, or after
                // its result when it had finished its work.
                case "SendMessage":
                  return Effect.sync(() => {
                    translation.handedIn(input.message.id);
                    handIn(input.message);
                  });
                case "StopTurn":
                  return Effect.andThen(
                    Effect.sync(() => {
                      translation.stopped();
                      waiting.stopAnswering();
                    }),
                    Deferred.succeed(stop, undefined),
                  );
                case "AnswerRequest": {
                  const answer = Effect.sync(() => waiting.answer(input.request, input.answer));
                  // An approval waits for Claude Code's mode change on its own, so that a
                  // stop after it is taken at once.
                  return input.answer._tag === "Approve" &&
                    waiting.takes(input.request, input.answer)
                    ? Effect.forkScoped(
                        Effect.andThen(goOnInPermissionMode(started, start), answer),
                      ).pipe(Effect.asVoid)
                    : answer;
                }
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
          const turn = claudeCodeTurn(sdk, start, read, translation, {
            canUseTool,
            requests: Stream.fromQueue(requests),
            stop,
            started,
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
  /** Claude Code's query, once it has started its session. */
  readonly started: Deferred.Deferred<AgentQuery>;
}

/**
 * How long Claude Code is given to set the mode an approved plan goes on in; after it, the
 * plan is allowed all the same.
 */
export const modeChangeLimit = Duration.seconds(5);

/**
 * Sets Claude Code, before an approved plan is allowed, to the mode of the Session's
 * Permission Mode, which it goes on in out of its plan mode. When Claude Code refuses or does
 * not answer within the limit, the plan is allowed all the same, and Claude Code goes on in
 * the mode it leaves its plan mode for, which asks at least as much as the Session's.
 */
const goOnInPermissionMode = (
  started: Deferred.Deferred<AgentQuery>,
  start: TurnStart,
): Effect.Effect<void> =>
  Deferred.await(started).pipe(
    Effect.flatMap((running) => running.setPermissionMode(claudeCodeMode(start.permissionMode))),
    Effect.timeoutOption(modeChangeLimit),
    Effect.flatMap((set) =>
      Option.isSome(set)
        ? Effect.void
        : Effect.logWarning("Claude Code did not set the mode for the approved plan in time."),
    ),
    Effect.catch((error) =>
      Effect.logWarning(
        "Claude Code did not take the Permission Mode for the approved plan.",
        error.message,
      ),
    ),
  );

// One query of Claude Code in the Turn, on the conversation the options name: its messages,
// translated, up to Claude Code's refusal to resume the conversation at the place the options
// name, which `refused` is told and which ends the query without a Turn's end. A stop
// interrupts it, so that Claude Code keeps in its conversation that the user stopped it, and
// the result that follows ends the Turn as interrupted. The query counts as started once
// Claude Code has started its session, so that a query it refused to start is none.
const claudeCodeQuery = (
  sdk: AgentSdk,
  start: TurnStart,
  read: () => AsyncIterable<SDKUserMessage>,
  translation: Translation,
  { canUseTool, started, stop }: TurnControls,
  conversation: ReturnType<typeof conversationOptions>,
  refused: () => void,
): Stream.Stream<HarnessReport> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const running = yield* sdk.query({
        prompt: read(),
        options: {
          cwd: start.workingFolder,
          ...conversation,
          ...modeOptions(start),
          ...pickedOptions(start.picks),
          canUseTool,
          includePartialMessages: true,
          // A subagent's text and thinking too, not only its tool calls.
          forwardSubagentText: true,
          // Claude Code sends the user's message back under the id it was handed in under; and
          // it streams its thinking summarized, where under the Agent SDK it streams none of
          // the text by default. Only the display is passed: the Agent SDK's `thinking` option
          // with a display would also pass `--thinking=adaptive` and so turn thinking on over
          // the user's own setting of it.
          extraArgs: { "replay-user-messages": null, "thinking-display": "summarized" },
        },
      });
      yield* Deferred.await(stop).pipe(
        Effect.andThen(running.interrupt),
        Effect.catch((error) =>
          Effect.logWarning("Claude Code could not be interrupted.", error.message),
        ),
        Effect.forkScoped,
      );
      const startedUp = withStartUp(running);
      const place =
        conversation !== null && "resumeSessionAt" in conversation
          ? conversation.resumeSessionAt
          : undefined;
      let begun = false;
      return running.messages.pipe(
        Stream.takeWhile((message) => {
          begun ||= message.type === "system" && message.subtype === "init";
          const refusing = !begun && refusesPlace(message, place);
          if (refusing) {
            refused();
          }
          return !refusing;
        }),
        Stream.tap((message) =>
          message.type === "system" && message.subtype === "init"
            ? Deferred.succeed(started, running)
            : Effect.void,
        ),
        Stream.flatMap((message) => startedUp(translation.read(message))),
        Stream.catch((error) =>
          translation.isStopped
            ? Stream.fromEffectDrain(
                Effect.logWarning("Claude Code failed after the user stopped it.", error.message),
              )
            : failedTurn(error.message),
        ),
      );
    }),
  ).pipe(Stream.catch(notStarted));

// Claude Code's Turn: its query, translated, with the reports of its Harness Requests beside
// it. When Claude Code refuses to resume the conversation at the place DM Bench kept, as one
// it never wrote to its file, it took none of the Turn's messages, and the Turn goes on in a
// new conversation, so that the Session is never stuck on that place; what came before is
// then left behind with the old one. Messages that end without a result after a stop end the
// Turn as interrupted.
const claudeCodeTurn = (
  sdk: AgentSdk,
  start: TurnStart,
  read: () => AsyncIterable<SDKUserMessage>,
  translation: Translation,
  controls: TurnControls,
): Stream.Stream<HarnessReport> => {
  let refused = false;
  const query = (conversation: ReturnType<typeof conversationOptions>) =>
    claudeCodeQuery(sdk, start, read, translation, controls, conversation, () => {
      refused = true;
    });
  const afresh = Stream.fromEffectDrain(
    Effect.logWarning(
      "Claude Code refused to resume its conversation at the place DM Bench kept; the Turn goes on in a new conversation.",
      { conversation: start.resume?.conversationId, place: start.resume?.resumeAt },
    ),
  ).pipe(Stream.concat(query(conversationOptions({ ...start, resume: null }))));
  return query(conversationOptions(start)).pipe(
    Stream.concat(
      Stream.suspend(() => (refused && !translation.isStopped ? afresh : Stream.empty)),
    ),
    Stream.merge(controls.requests, { haltStrategy: "left" }),
    Stream.concat(
      Stream.suspend(() => (translation.isStopped ? Stream.make(interruptedTurn) : Stream.empty)),
    ),
  );
};

/** Claude Code's small Model, by the name Claude Code gives it. */
export const smallModel = "haiku";

/**
 * The options of a title call: on Claude Code's small Model, without thinking, with DM Bench's
 * instruction as its system prompt, with no tools and no MCP server, the prompt taken as
 * written, no hook run, only the user's own settings read, in the home folder, and saved as no
 * conversation of Claude Code's.
 */
const titleOptions = (instruction: string) =>
  ({
    cwd: homedir(),
    model: smallModel,
    thinking: { type: "disabled" },
    systemPrompt: instruction,
    tools: [],
    strictMcpConfig: true,
    verbatimPrompts: true,
    maxTurns: 1,
    settingSources: ["user"],
    settings: { disableAllHooks: true },
    settingsDelivery: "argv",
    persistSession: false,
  }) satisfies OnceParams["options"];

/**
 * What the Harness Adapter reads of the result Claude Code gives a title call, checked where it
 * enters: whether it succeeded, its text, and its errors.
 */
const TitleResult = Schema.Struct({
  subtype: Schema.String,
  is_error: Schema.Boolean,
  result: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
});

const decodeTitleResult = Schema.decodeUnknownEffect(TitleResult);

const titleNotMade = (message: string): TitleNotMade => ({ _tag: "TitleNotMade", message });

// The title Claude Code's result gives, or Claude Code's own words on why it gives none.
const titleOf = (result: typeof TitleResult.Type): Effect.Effect<string, TitleNotMade> => {
  if (result.subtype === "success" && !result.is_error && result.result !== undefined) {
    return Effect.succeed(result.result);
  }
  const words = result.subtype === "success" ? result.result : result.errors?.join("\n");
  return Effect.fail(
    titleNotMade(
      words === undefined || words === ""
        ? `Claude Code ended the title call with ${result.subtype}.`
        : words,
    ),
  );
};

// A title for the first message, as Claude Code's small Model answers DM Bench's instruction in
// a Claude Code process of its own, through the Agent SDK. Interrupting it closes the query,
// which ends that process as a Turn's is ended.
const makeTitle =
  (sdk: AgentSdk) =>
  (asked: TitleAsked): Effect.Effect<string, TitleNotMade> =>
    Effect.scoped(
      Effect.gen(function* () {
        const messages = yield* sdk.queryOnce({
          prompt: asked.message,
          options: titleOptions(asked.instruction),
        });
        const result = yield* messages.pipe(
          Stream.filter((message) => message.type === "result"),
          Stream.runHead,
        );
        if (Option.isNone(result)) {
          return yield* Effect.fail(titleNotMade("Claude Code gave no result to the title call."));
        }
        const read = yield* decodeTitleResult(result.value).pipe(
          Effect.mapError((issue) =>
            titleNotMade(`Claude Code's result to the title call: ${issue.message}`),
          ),
        );
        return yield* titleOf(read);
      }),
    ).pipe(
      Effect.catchTags({
        AgentSdkFailed: (error) => Effect.fail(titleNotMade(error.message)),
        ClaudeMissing: () => Effect.fail(titleNotMade("No `claude` is on the PATH.")),
      }),
    );

// Names one of Claude Code's conversations through the Agent SDK's own function for it, which
// appends the name to the conversation's file as Claude Code's own `/rename` does; no process
// of Claude Code's runs for it.
const nameConversation =
  (sdk: AgentSdk) =>
  (naming: ConversationNaming): Effect.Effect<void, ConversationNotNamed> =>
    sdk
      .renameSession({
        sessionId: naming.conversationId,
        title: naming.name,
        dir: naming.workingFolder,
      })
      .pipe(
        Effect.mapError((error): ConversationNotNamed => ({
          _tag: "ConversationNotNamed",
          message: error.message,
        })),
      );

export interface ClaudeCodeOptions {
  /** Where the Agent SDK's messages come from: the real Agent SDK unless named. */
  readonly sdk?: AgentSdk;
}

/** The Claude Code Harness Adapter, a Module that fills the Host's Slot for a Harness Adapter. */
export const claudeCodeAdapter = (options: ClaudeCodeOptions = {}): HostModule => {
  const sdk = options.sdk ?? agentSdk;
  const harnessAdapter: HarnessAdapter = {
    name: harnessName,
    // Claude Code takes a message handed in while it works at its next step, into the same
    // turn.
    capabilities: ["messageWhileTurnRuns"],
    installCommand,
    signInCommand,
    conversationRetentionSetting,
    permissionModes,
    plan: true,
    askOptions: askOptions(sdk),
    runTurn: runTurn(sdk),
    makeTitle: makeTitle(sdk),
    nameConversation: nameConversation(sdk),
  };
  return { id: "claude-code", harnessAdapter };
};

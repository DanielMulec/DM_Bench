/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type {
  ConversationNaming,
  ConversationNotNamed,
  HarnessAdapter,
  HarnessReport,
  HostModule,
  OptionsAnswer,
  TitleAsked,
  StreamInput,
  TitleNotMade,
  TurnStart,
} from "@dm-bench/core/host";
import { Deferred, Duration, Effect, Option, Queue, Schema, Stream } from "effect";
import { homedir } from "node:os";

import { agentSdk } from "./agent-sdk.ts";
import type { AgentQuery, AgentSdk, OnceParams } from "./agent-sdk.ts";
import { claudeCodeMode, permissionModes } from "./modes.ts";
import { optionsAnswerOf } from "./options.ts";
import { promptOf } from "./prompt.ts";
import { answerRequests, WaitingRequests } from "./requests.ts";
import { Translation } from "./translation.ts";
import { claudeCodeTurn } from "./turn-query.ts";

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

// After the last Background Task ended, the stream waits this long for the Turn Claude Code
// starts by itself for the task's notice, before it ends Claude Code's process (#63).
const noticeTurnWithin = Duration.seconds(10);

const runTurn =
  (sdk: AgentSdk) =>
  (start: TurnStart, inputs: Stream.Stream<StreamInput>): Stream.Stream<HarnessReport> =>
    Stream.suspend(() => {
      const { end, handIn, read } = promptOf(start.message);
      const translation = new Translation(start.message.id, start.resume !== null, start.todoList);
      const waiting = new WaitingRequests();
      return Stream.unwrap(
        Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const stops = yield* Queue.unbounded<void>();
          const started = yield* Deferred.make<AgentQuery>();
          const beside = yield* Queue.unbounded<HarnessReport>();
          const report = (reports: ReadonlyArray<HarnessReport>) => {
            Queue.offerAllUnsafe(beside, reports);
          };
          const after = (limit: Duration.Duration, reports: () => ReadonlyArray<HarnessReport>) =>
            Effect.sleep(limit).pipe(
              Effect.andThen(Effect.sync(() => report(reports()))),
              Effect.forkIn(scope),
              Effect.asVoid,
            );
          const stopTurn = Effect.suspend(() => {
            const stopped = translation.stopped();
            waiting.stopAnswering();
            return Effect.andThen(
              Queue.offer(stops, undefined),
              stopped === null ? Effect.void : after(stopLimit, () => translation.givenUp(stopped)),
            );
          });
          yield* inputs.pipe(
            Stream.runForEach((input) => {
              switch (input._tag) {
                case "SendMessage":
                  return Effect.sync(() => {
                    translation.handedIn(input.message.id);
                    handIn(input.message);
                  });
                case "StopTurn":
                  return stopTurn;
                case "AnswerRequest": {
                  const answer = Effect.sync(() => waiting.answer(input.request, input.answer));
                  if (
                    input.answer._tag === "Approve" &&
                    waiting.takes(input.request, input.answer)
                  ) {
                    const answerInPermissionMode = Effect.andThen(
                      goOnInPermissionMode(started, start),
                      answer,
                    );
                    return Effect.forkScoped(answerInPermissionMode).pipe(Effect.asVoid);
                  }
                  return answer;
                }
                case "StartTurn":
                  return Effect.sync(() => {
                    report(translation.turnHandedIn(input.message.id));
                    waiting.answerAgain();
                    handIn(input.message);
                  });
              }
            }),
            Effect.forkScoped,
          );
          const canUseTool = answerRequests(translation, waiting, (opened) => report([opened]));
          return claudeCodeTurn(sdk, start, read, translation, {
            canUseTool,
            beside: Stream.fromQueue(beside),
            stops,
            started,
            timeWait: (wait) => after(noticeTurnWithin, () => translation.waitOver(wait)),
            harnessTurnBegan: () => waiting.answerAgain(),
          });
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

/**
 * How long Claude Code is given to set the mode of the Session's Permission Mode before an
 * approved plan is allowed; after it, or when Claude Code refuses, the plan is allowed all the
 * same, and Claude Code goes on in the mode it leaves its plan mode for, which asks at least
 * as much as the Session's (#46).
 */
export const modeChangeLimit = Duration.seconds(5);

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

/** Claude Code's small Model, by the name Claude Code gives it. */
export const smallModel = "haiku";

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

const TitleResult = Schema.Struct({
  subtype: Schema.String,
  is_error: Schema.Boolean,
  result: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
});
type TitleResult = typeof TitleResult.Type;

const decodeTitleResult = Schema.decodeUnknownEffect(TitleResult);

const titleNotMade = (message: string): TitleNotMade => ({ _tag: "TitleNotMade", message });

const titleOf = (result: TitleResult): Effect.Effect<string, TitleNotMade> => {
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
    // Claude Code takes a message handed in while it works at its next step, into its turn (#48).
    capabilities: ["messageWhileTurnRuns", "backgroundTasks"],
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

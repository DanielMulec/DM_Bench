/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type {
  AdapterHost,
  HarnessAdapter,
  HarnessReport,
  HarnessAnswer,
  HostModule,
  TitleAsked,
  StreamInput,
  TitleNotMade,
  TurnStart,
} from "@dm-bench/core/host";
import { Clock, Deferred, Duration, Effect, Fiber, Option, Queue, Schema, Stream } from "effect";
import { homedir } from "node:os";

import { agentSdkOn, refreshingWhenMissing } from "./agent-sdk.ts";
import type { AgentSdk, OnceParams } from "./agent-sdk.ts";
import { claudeCodeMode, modeOptions, permissionModes } from "./modes.ts";
import type { ReportedMode, SettableMode } from "./modes.ts";
import { nameConversation, namesOnQuery } from "./naming.ts";
import { harnessAnswerOf } from "./options.ts";
import { hostFolders, trustRecorder } from "./project-trust.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";
import { promptOf } from "./prompt.ts";
import { answerRequests, WaitingRequests } from "./requests.ts";
import { Translation } from "./translation.ts";
import { claudeCodeTurn } from "./turn-query.ts";
import type { StartedQuery } from "./turn-query.ts";
import { afterTheMode, UnreadStart } from "./unread-start.ts";

export type { AgentSdk } from "./agent-sdk.ts";
export { agentSdk, agentSdkSearching } from "./agent-sdk.ts";

/** The name the interface shows for this Harness. */
export const harnessName = "Claude Code";

/** The command that installs Claude Code, from its own documentation; DM Bench never runs it. */
export const installCommand = "curl -fsSL https://claude.ai/install.sh | bash";

/** The command that signs Claude Code in; DM Bench never runs it. */
export const signInCommand = "claude auth login";

/** Claude Code's setting of the days it keeps its conversations; DM Bench never changes it. */
export const conversationRetentionSetting = "cleanupPeriodDays";

/**
 * How long Claude Code is given to end a Turn the user stopped, and to answer the stop of one of
 * its tasks; after it, the Turn ends as interrupted all the same, and a task stays as Claude
 * Code reports it.
 */
export const stopLimit = Duration.seconds(5);

/**
 * How long Claude Code is given for its start-up answer when it is asked without a message;
 * after it, Claude Code is ended as a Turn's is, and no Harness Option and no Slash Command is
 * declared.
 */
export const startUpLimit = Duration.seconds(30);

const askDeclarations =
  (sdk: AgentSdk) =>
  (workingFolder: string): Effect.Effect<HarnessAnswer | null> =>
    sdk.startUp(workingFolder).pipe(
      Effect.timeoutOption(startUpLimit),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.as(
              Effect.logWarning("Claude Code gave no start-up answer within the limit."),
              null,
            ),
          onSome: (answer) => Effect.succeed(harnessAnswerOf(answer)),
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

// After the last Background Task ended, the stream is held this long for the Turn Claude Code
// starts by itself for the task's notice (#63); a message of the user's meanwhile answers it.
export const noticeTurnWithin = Duration.seconds(10);

const runTurn =
  (sdk: AgentSdk) =>
  (start: TurnStart, inputs: Stream.Stream<StreamInput>): Stream.Stream<HarnessReport> =>
    Stream.suspend(() => {
      const { claudeCodeStarted, end, handIn, read, wasRead } = promptOf(start.message);
      const waiting = new WaitingRequests();
      return Stream.unwrap(
        Effect.gen(function* () {
          const clock = yield* Clock.Clock;
          const translation = new Translation(
            start.message.id,
            start.resume !== null,
            start.todoList,
            () => clock.currentTimeMillisUnsafe(),
          );
          translation.messageHandedIn(start.message);
          const scope = yield* Effect.scope;
          const stops = yield* Queue.unbounded<void>();
          const started = yield* Deferred.make<StartedQuery>();
          yield* Deferred.await(started).pipe(
            Effect.andThen(Effect.sync(claudeCodeStarted)),
            Effect.forkScoped,
          );
          const beside = yield* Queue.unbounded<HarnessReport>();
          const handIns = yield* Queue.unbounded<Effect.Effect<void>>();
          yield* Queue.take(handIns).pipe(Effect.flatten, Effect.forever, Effect.forkScoped);
          const taskStops = yield* Queue.unbounded<string | undefined>();
          yield* Queue.take(taskStops).pipe(
            Effect.flatMap((taskId) => stopTaskWithinTheLimit(started, taskId)),
            Effect.forever,
            Effect.forkScoped,
          );
          let current: Pick<TurnStart, "permissionMode" | "plan"> = start;
          let liveMode: ReportedMode = modeOptions(start).permissionMode;
          let withheld: number | null = null;
          const unreadStart = new UnreadStart(wasRead);
          const report = (reports: ReadonlyArray<HarnessReport>) => {
            Queue.offerAllUnsafe(beside, reports);
          };
          const handName = yield* namesOnQuery(started, report, {
            handing: (name) => translation.namedByHost(name),
            refused: (name) => translation.refusedToHost(name),
          });
          const after = (
            limit: Duration.Duration,
            reports: () => ReadonlyArray<HarnessReport>,
          ): Effect.Effect<void> =>
            Effect.sleep(limit).pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  report(reports());
                  return timeTheWaitBegun;
                }),
              ),
              Effect.forkIn(scope),
              Effect.asVoid,
            );
          const timeWait = (wait: number) =>
            after(noticeTurnWithin, () => translation.tasks.waitOver(wait));
          const timeTheWaitBegun = Effect.suspend(() => {
            const wait = translation.tasks.takeWaitBegun();
            return wait === null ? Effect.void : timeWait(wait);
          });
          const stopTurn = Effect.suspend(() => {
            const stopped = translation.stopped();
            waiting.stopAnswering();
            return Effect.andThen(
              Queue.offer(stops, undefined),
              stopped === null ? Effect.void : after(stopLimit, () => translation.givenUp(stopped)),
            );
          });
          const startNext = (next: Extract<StreamInput, { readonly _tag: "StartTurn" }>) => {
            unreadStart.begun(next.message.id);
            report(translation.turnHandedIn(next.message.id));
            translation.messageHandedIn(next.message);
            waiting.answerAgain();
            current = next;
            const turn = translation.turnNumber;
            const mode = modeOptions(next).permissionMode;
            const set =
              mode === liveMode
                ? Effect.succeed<ModeOfNextTurn>({ _tag: "Taken" })
                : setModeOfNextTurn(started, mode);
            return Effect.flatMap(set, (answer) =>
              Effect.suspend(() => {
                const then = afterTheMode(answer, translation.runs(turn), unreadStart.over);
                switch (then._tag) {
                  case "handIn":
                    liveMode = mode;
                    unreadStart.handedIn(handIn(next.message));
                    return Effect.void;
                  case "givenUp":
                    withheld = turn;
                    unreadStart.withheld();
                    report(translation.givenUp(turn, { words: then.words }));
                    return timeTheWaitBegun;
                  case "withheld":
                    withheld = turn;
                    unreadStart.withheld();
                    return Effect.void;
                  case "queryOver":
                    return Effect.void;
                }
              }),
            );
          };
          const sendNext = (sent: Extract<StreamInput, { readonly _tag: "SendMessage" }>) => {
            translation.handedIn(sent.message.id);
            const turn = translation.turnNumber;
            return Effect.sync(() => {
              if (withheld !== turn) {
                handIn(sent.message);
              }
            });
          };
          const consuming = yield* inputs.pipe(
            Stream.runForEach((input) => {
              switch (input._tag) {
                case "SendMessage":
                  return Effect.suspend(() => Queue.offer(handIns, sendNext(input)));
                case "StopTurn":
                  return stopTurn;
                case "AnswerRequest": {
                  const answer = Effect.sync(() => waiting.answer(input.request, input.answer));
                  if (
                    input.answer._tag === "Approve" &&
                    waiting.takes(input.request, input.answer)
                  ) {
                    const answerInPermissionMode = Effect.andThen(
                      goOnInPermissionMode(started, current),
                      answer,
                    );
                    return Effect.forkScoped(answerInPermissionMode).pipe(Effect.asVoid);
                  }
                  return answer;
                }
                case "StartTurn":
                  return Effect.suspend(() => Queue.offer(handIns, startNext(input)));
                case "StopTask":
                  return Queue.offer(taskStops, translation.tasks.taskIdOf(input.task));
                case "NameConversation":
                  return handName(input);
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
            timeWait,
            harnessTurnBegan: () => waiting.answerAgain(),
            modeSeen: (mode) => {
              liveMode = mode;
            },
            unread: () => unreadStart.unread,
            queryOver: Effect.andThen(
              Fiber.interrupt(consuming),
              Effect.sync(() => unreadStart.queryEnded()),
            ),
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
 * How Claude Code took the mode set before a next Turn's message is handed in; `words` is null
 * when it gave no answer within `modeChangeLimit`. A Turn whose mode was not taken fails, and no
 * message of it is handed in, as also once it was stopped while its mode was set.
 */
type ModeOfNextTurn =
  | { readonly _tag: "Taken" }
  | { readonly _tag: "NotTaken"; readonly words: string | null };

const setModeWithinTheLimit = (started: Deferred.Deferred<StartedQuery>, mode: SettableMode) =>
  Deferred.await(started).pipe(
    Effect.flatMap((running) => running.setPermissionMode(mode)),
    Effect.timeoutOption(modeChangeLimit),
  );

const setModeOfNextTurn = (
  started: Deferred.Deferred<StartedQuery>,
  mode: SettableMode,
): Effect.Effect<ModeOfNextTurn> =>
  setModeWithinTheLimit(started, mode).pipe(
    Effect.map((set): ModeOfNextTurn =>
      Option.isSome(set) ? { _tag: "Taken" } : { _tag: "NotTaken", words: null },
    ),
    Effect.catch((error) =>
      Effect.succeed<ModeOfNextTurn>({ _tag: "NotTaken", words: error.message }),
    ),
    Effect.tap((answer) =>
      answer._tag === "Taken"
        ? Effect.void
        : Effect.logWarning("Claude Code did not take the mode of the next Turn.", answer.words),
    ),
  );

const stopTaskWithinTheLimit = (
  started: Deferred.Deferred<StartedQuery>,
  taskId: string | undefined,
) =>
  taskId === undefined
    ? Effect.logWarning("The stop of a task Claude Code no longer runs was passed over.")
    : Deferred.await(started).pipe(
        Effect.flatMap((running) => running.stopTask(taskId)),
        Effect.timeoutOption(stopLimit),
        Effect.flatMap((answered) =>
          Option.isSome(answered)
            ? Effect.void
            : Effect.logWarning("Claude Code did not answer the stop of a task in time.", taskId),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Claude Code did not stop the task.", taskId, error.message),
        ),
      );

/**
 * How long Claude Code is given to set the Session's Permission Mode before an approved plan is
 * allowed; after it, or on a refusal, the plan is allowed all the same, in the mode Claude Code
 * leaves its plan mode for, which asks at least as much as the Session's (#46).
 */
export const modeChangeLimit = Duration.seconds(5);

const goOnInPermissionMode = (
  started: Deferred.Deferred<StartedQuery>,
  start: Pick<TurnStart, "permissionMode">,
): Effect.Effect<void> =>
  setModeWithinTheLimit(started, claudeCodeMode(start.permissionMode)).pipe(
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

export interface ClaudeCodeOptions {
  /** Where the Agent SDK's messages come from: the real Agent SDK unless named. */
  readonly sdk?: AgentSdk;
  /**
   * Where Claude Code keeps its file, in which the adapter records Project Trust: by the Host's
   * home folder and `CLAUDE_CONFIG_DIR` unless named.
   */
  readonly folders?: ClaudeCodeFolders;
}

/** The Claude Code Harness Adapter, a Module that fills the Host's Slot for a Harness Adapter. */
export const claudeCodeAdapter = (options: ClaudeCodeOptions = {}): HostModule => {
  const harnessAdapter = (host: AdapterHost): HarnessAdapter => {
    const sdk = refreshingWhenMissing(options.sdk ?? agentSdkOn(host), host);
    return {
      name: harnessName,
      // Claude Code takes a message handed in while it works at its next step, into its turn (#48).
      capabilities: ["messageWhileTurnRuns", "backgroundTasks", "images"],
      installCommand,
      signInCommand,
      conversationRetentionSetting,
      permissionModes,
      plan: true,
      askDeclarations: askDeclarations(sdk),
      runTurn: runTurn(sdk),
      makeTitle: makeTitle(sdk),
      nameConversation: nameConversation(sdk),
      // A running query takes a name at any time, also while a turn runs (#91).
      namesOnStream: true,
      recordTrust: trustRecorder(options.folders ?? hostFolders),
    };
  };
  return { id: "claude-code", harnessAdapter };
};

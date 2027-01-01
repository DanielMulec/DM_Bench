/**
 * The Host half of the Claude Code Harness Adapter: it drives the user's installed `claude`
 * through the Agent SDK for TypeScript, on whatever it is signed in with, and never reads,
 * stores or forwards a credential (ADR 0017).
 */
import type {
  AdapterHost,
  HarnessAdapter,
  HarnessAnswer,
  HarnessReport,
  HarnessStream,
  HostModule,
  StreamInput,
  TurnSettings,
  TurnStart,
} from "@dm-bench/core/host";
import type { SessionItemId } from "@dm-bench/core/shapes";
import { Clock, Deferred, Duration, Effect, Fiber, Option, Queue, Stream } from "effect";

import { agentSdkOn, refreshingWhenMissing } from "./agent-sdk.ts";
import type { AgentSdk } from "./agent-sdk.ts";
import { afterTheSettings, HandedMessages, unreadBeforeTheEnd } from "./handed-messages.ts";
import { noClaude } from "./installed-claude.ts";
import { claudeCodeMode, modeOptions, permissionModes } from "./modes.ts";
import { nameConversation, namesOnQuery } from "./naming.ts";
import { harnessAnswerOf } from "./options.ts";
import { readTailFromDisk } from "./conversation-file.ts";
import type { TailReader } from "./conversation-file.ts";
import { ReportedConversation } from "./outside-turns.ts";
import { hostFolders, trustRecorder } from "./project-trust.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";
import { promptOf } from "./prompt.ts";
import { answerRequests, WaitingRequests } from "./requests.ts";
import { RunningProcess } from "./running-process.ts";
import { makeTitle } from "./title-call.ts";
import { Translation } from "./translation.ts";
import { claudeCodeTurn } from "./turn-query.ts";
import type { StartedQuery } from "./turn-query.ts";

export type { AgentSdk } from "./agent-sdk.ts";
export { settingsChangeLimit } from "./running-process.ts";
export { smallModel } from "./title-call.ts";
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
            error._tag === "ClaudeMissing" ? noClaude : error.message,
          ),
          null,
        ),
      ),
    );

// After the last Background Task ended, the stream is held this long for the Turn Claude Code
// starts by itself for the task's notice (#63); a message of the user's meanwhile answers it.
export const noticeTurnWithin = Duration.seconds(10);

const reportsOf = (
  sdk: AgentSdk,
  start: TurnStart,
  inputs: Stream.Stream<StreamInput>,
  claudeCode: RunningProcess,
  conversation: ReportedConversation,
): Stream.Stream<HarnessReport> =>
  Stream.suspend(() => {
    const prompt = promptOf(start.message);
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
        claudeCode.watchTasks(() => translation.tasks.running);
        const scope = yield* Effect.scope;
        const stops = yield* Queue.unbounded<void>();
        const { started } = claudeCode;
        yield* Deferred.await(started).pipe(
          Effect.andThen(Effect.sync(prompt.claudeCodeStarted)),
          Effect.forkScoped,
        );
        const beside = yield* Queue.unbounded<HarnessReport>();
        const handIns = yield* Queue.unbounded<Effect.Effect<void>>();
        yield* Queue.take(handIns).pipe(Effect.flatten, Effect.forever, Effect.forkScoped);
        // A Stop that waited behind another is for the task as it is now: the stop of a subagent makes
        // Claude Code end its command too (#120).
        const taskStops = yield* Queue.unbounded<SessionItemId>();
        yield* Queue.take(taskStops).pipe(
          Effect.flatMap((task) =>
            stopTaskWithinTheLimit(started, translation.tasks.taskIdOf(task)),
          ),
          Effect.forever,
          Effect.forkScoped,
        );
        const messages = new HandedMessages(start.message.id, translation.turnNumber, prompt);
        const settled = (reports: ReadonlyArray<HarnessReport>) => {
          messages.noteItsOwnTurn(reports, translation.turnNumber);
          return unreadBeforeTheEnd(reports, messages, translation);
        };
        const report = (reports: ReadonlyArray<HarnessReport>) => {
          Queue.offerAllUnsafe(beside, settled(reports));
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
          const heldForTasks = translation.turnHandedIn(next.message.id);
          const turn = translation.turnNumber;
          messages.begun(next.message.id, turn);
          report(heldForTasks);
          translation.messageHandedIn(next.message);
          const mode = modeOptions(next).permissionMode;
          const set = claudeCode.setForNextTurn(
            next.picks,
            mode,
            () => translation.runs(turn) && !messages.over,
          );
          return Effect.flatMap(set, (answer) =>
            Effect.suspend(() => {
              const then = afterTheSettings(answer, translation.runs(turn), messages.over);
              switch (then._tag) {
                case "handIn":
                  messages.handIn(next.message.id, () => prompt.handIn(next.message));
                  return Effect.void;
                case "givenUp":
                  messages.closeTurn(turn);
                  report([
                    ...messages.withheld(next.message.id),
                    ...translation.givenUp(turn, { words: then.words }),
                  ]);
                  return timeTheWaitBegun;
                case "withheld":
                  messages.closeTurn(turn);
                  report(messages.withheld(next.message.id));
                  return Effect.void;
                case "queryOver":
                  return Effect.void;
              }
            }),
          );
        };
        const sendNext = (sent: Extract<StreamInput, { readonly _tag: "SendMessage" }>) => {
          const { id } = sent.message;
          const isClosed = () => messages.isClosed(sent.intoTurn);
          messages.sentInto(id);
          if (!isClosed()) {
            translation.handedIn(id);
          }
          return Effect.sync(() => {
            if (isClosed()) {
              report(messages.withheld(id));
            } else {
              messages.handIn(id, () => prompt.handIn(sent.message));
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
                if (input.answer._tag === "Approve" && waiting.takes(input.request, input.answer)) {
                  // After a Stop meanwhile, no mode is reported and no answer handed (#94, #95).
                  const { permissionMode, request } = input;
                  const answerInPermissionMode = claudeCode
                    .setApprovedMode(claudeCodeMode(permissionMode))
                    .pipe(
                      Effect.tap((taken) =>
                        taken && waiting.takes(request, input.answer)
                          ? Effect.sync(() =>
                              report([{ _tag: "PermissionModeTaken", request, permissionMode }]),
                            )
                          : Effect.void,
                      ),
                      Effect.andThen(answer),
                    );
                  return Effect.forkScoped(answerInPermissionMode).pipe(Effect.asVoid);
                }
                return answer;
              }
              case "StartTurn":
                return Effect.suspend(() => Queue.offer(handIns, startNext(input)));
              case "StopTask":
                return Queue.offer(taskStops, input.task);
              case "NameConversation":
                return handName(input);
            }
          }),
          Effect.uninterruptible,
          Effect.forkScoped,
        );
        const canUseTool = answerRequests(translation, waiting, (opened) => report([opened]));
        return claudeCodeTurn(sdk, start, prompt.read, translation, {
          canUseTool,
          beside: Stream.fromQueue(beside),
          stops,
          started,
          opened: (running) => claudeCode.opened(running),
          timeWait,
          modeSeen: (mode) => claudeCode.modeSeen(mode),
          seen: (message) => conversation.seen(message),
          startedOn: (conversationId) => conversation.startedOn(conversationId),
          settled,
          firstUnread: () => messages.firstUnread,
          queryOver: Effect.suspend(() => {
            messages.queryEnding();
            return Effect.andThen(
              Fiber.interrupt(consuming),
              Effect.sync(() => messages.queryEnded()),
            );
          }),
        });
      }),
    ).pipe(
      Stream.ensuring(
        Effect.sync(() => {
          waiting.abandonAll();
          prompt.end();
        }),
      ),
    );
  });

const wentOnBesideTasks = (conversationId: string) =>
  Effect.logWarning(
    "Claude Code's conversation went on outside DM Bench; its process is kept for a Background Task, and takes the Turn without what was said there.",
    { conversation: conversationId },
  );

const takesTurnOf =
  (start: TurnStart, claudeCode: RunningProcess, conversation: ReportedConversation) =>
  (next: TurnSettings): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      // A new Permission Mode takes a new process, as in T3 Code and Orca (#93).
      const takesTheSettings =
        next.permissionMode === start.permissionMode
          ? claudeCode.takesNextTurn(next.picks)
          : Effect.succeed(false);
      // A process whose conversation went on outside is ended, and kept while a Background Task runs
      // on it, as in T3 Code (#96).
      if (claudeCode.runsTasks()) {
        const takes = yield* takesTheSettings;
        const seen = takes ? yield* conversation.wentOnOutside : undefined;
        if (seen?._tag === "WentOn") {
          yield* wentOnBesideTasks(seen.conversationId);
        }
        return takes;
      }
      const [takes, seen] = yield* Effect.all([takesTheSettings, conversation.wentOnOutside], {
        concurrency: "unbounded",
      });
      return takes && seen._tag !== "WentOn";
    });

const runTurn =
  (sdk: AgentSdk, folders: ClaudeCodeFolders, readTail: TailReader) =>
  (start: TurnStart, inputs: Stream.Stream<StreamInput>): HarnessStream => {
    const claudeCode = new RunningProcess(start.picks, modeOptions(start).permissionMode);
    const conversation = new ReportedConversation(folders, start.workingFolder, readTail);
    return {
      takesTurn: takesTurnOf(start, claudeCode, conversation),
      reports: reportsOf(sdk, start, inputs, claudeCode, conversation),
    };
  };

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

export interface ClaudeCodeOptions {
  /** Where the Agent SDK's messages come from: the real Agent SDK unless named. */
  readonly sdk?: AgentSdk;
  /**
   * Where Claude Code keeps its file, in which the adapter records Project Trust, and its
   * conversations' files: by the Host's home folder and `CLAUDE_CONFIG_DIR` unless named.
   */
  readonly folders?: ClaudeCodeFolders;
  /** How the end of a conversation's file is read: from disk unless named. */
  readonly readTail?: TailReader;
}

/** The Claude Code Harness Adapter, a Module that fills the Host's Slot for a Harness Adapter. */
export const claudeCodeAdapter = (options: ClaudeCodeOptions = {}): HostModule => {
  const harnessAdapter = (host: AdapterHost): HarnessAdapter => {
    const sdk = refreshingWhenMissing(options.sdk ?? agentSdkOn(host), host);
    const folders = options.folders ?? hostFolders;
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
      runTurn: runTurn(sdk, folders, options.readTail ?? readTailFromDisk),
      makeTitle: makeTitle(sdk),
      nameConversation: nameConversation(sdk),
      // A running query takes a name at any time, also while a turn runs (#91).
      namesOnStream: true,
      recordTrust: trustRecorder(folders),
    };
  };
  return { id: "claude-code", harnessAdapter };
};

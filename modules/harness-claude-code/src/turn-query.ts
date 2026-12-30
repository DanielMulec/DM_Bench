import type { CanUseTool, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessAnswer, HarnessReport, TurnStart } from "@dm-bench/core/host";
import { HarnessMissing } from "@dm-bench/core/shapes";
import type { SlashCommand } from "@dm-bench/core/shapes";
import { Deferred, Duration, Effect, Option, Queue, Schema, Stream } from "effect";

import type { AgentQuery, AgentSdk, AgentSdkFailed, ClaudeMissing } from "./agent-sdk.ts";
import { modeOptions, ReportedMode } from "./modes.ts";
import { harnessAnswerOf, pickedOptions } from "./options.ts";
import { refusesPlace } from "./resume-position.ts";
import { changedSlashCommands } from "./slash-commands.ts";
import { ClaudeConversationId } from "./uuid.ts";
import type { TitleToRead, Translation } from "./translation.ts";

const decodeModeReport = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.Literals(["init", "status"]),
    permissionMode: ReportedMode,
  }),
);

const failedTurn = (message: string): Stream.Stream<HarnessReport> =>
  Stream.make({ _tag: "TurnEnded", reason: "failed", message, stopReason: null, usage: null });

const keptBackOrFailed = (
  translation: Translation,
  message: string,
  firstUnread: boolean,
): Stream.Stream<HarnessReport> => {
  const keptBack = translation.keptBackEnd(firstUnread);
  return keptBack.length > 0 ? Stream.fromIterable(keptBack) : failedTurn(message);
};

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

const isInit = (message: SDKMessage): boolean =>
  message.type === "system" && message.subtype === "init";

// Each Turn's start in a folder replaces what the Host keeps of what the Harness declares there
// (#68), also a Turn on a process that runs already, which gives no start-up answer of its own:
// Claude Code begins each of its turns with an `init`.
const declarationsOf = (running: AgentQuery) => {
  let answer: HarnessAnswer | undefined;
  let changed: ReadonlyArray<SlashCommand> | undefined;
  let turnsBegun = 0;
  const declaredLast = (): ReadonlyArray<HarnessReport> => {
    if (answer === undefined) {
      return changed === undefined
        ? []
        : [{ _tag: "SlashCommandsChanged", slashCommands: changed }];
    }
    const slashCommands = changed ?? answer.slashCommands;
    return [{ _tag: "HarnessAnswered", answer: { declare: answer.declare, slashCommands } }];
  };
  return (message: SDKMessage, reports: Stream.Stream<HarnessReport>) =>
    Stream.unwrap(
      Effect.map(running.startUpAnswer, (startUp) => {
        const declared: Array<HarnessReport> = [];
        if (answer === undefined && Option.isSome(startUp)) {
          answer = harnessAnswerOf(startUp.value);
          declared.push({ _tag: "HarnessAnswered", answer });
        }
        const commands = changedSlashCommands(message);
        if (Option.isSome(commands)) {
          changed = commands.value;
          declared.push({ _tag: "SlashCommandsChanged", slashCommands: changed });
        }
        if (isInit(message)) {
          turnsBegun += 1;
          if (turnsBegun > 1) {
            declared.push(...declaredLast());
          }
        }
        return Stream.concat(Stream.fromIterable(declared), reports);
      }),
    );
};

const titleReadLimit = Duration.seconds(5);

// Where Claude Code ran the user's rename command and announced no name, the name is read from
// the conversation's file before the Turn's end (#72).
const withTitleRead = (
  sdk: AgentSdk,
  start: TurnStart,
  toRead: TitleToRead | null,
  reports: ReadonlyArray<HarnessReport>,
): Stream.Stream<HarnessReport> => {
  if (toRead === null) {
    return Stream.fromIterable(reports);
  }
  const stopped = Effect.promise(() => toRead.stopped);
  const named = sdk.readTitle({ sessionId: toRead.conversation, dir: start.workingFolder }).pipe(
    Effect.timeoutOption(titleReadLimit),
    Effect.raceFirst(Effect.as(stopped, Option.none())),
    Effect.map((title): ReadonlyArray<HarnessReport> =>
      Option.match(Option.flatMap(title, Option.fromNullishOr), {
        onNone: () => [],
        onSome: (name) => [{ _tag: "ConversationNamed", name }],
      }),
    ),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("Claude Code's title was not read.", error.message),
        [] satisfies ReadonlyArray<HarnessReport>,
      ),
    ),
  );
  const end = reports.findIndex((report) => report._tag === "TurnEnded");
  const at = end === -1 ? reports.length : end;
  return Stream.fromIterable(reports.slice(0, at)).pipe(
    Stream.concat(Stream.fromIterableEffect(named)),
    Stream.concat(Stream.fromIterable(reports.slice(at))),
  );
};

const conversationOptions = (start: TurnStart) =>
  start.resume === null
    ? start.title === null
      ? null
      : { title: start.title }
    : {
        resume: start.resume.conversationId,
        ...(start.resume.resumeAt === null ? null : { resumeSessionAt: start.resume.resumeAt }),
      };

/**
 * Claude Code's query once it has started its session, with Claude Code's id of that session, or
 * null where its start named none that is read.
 */
export interface StartedQuery extends AgentQuery {
  readonly conversationId: string | null;
}

const decodeStartedSession = Schema.decodeUnknownOption(
  Schema.Struct({
    session_id: ClaudeConversationId,
  }),
);

/** What a stream of Claude Code's is run with beside its start. */
export interface TurnControls {
  readonly canUseTool: CanUseTool;
  /**
   * The reports beside Claude Code's messages: of the Harness Requests as they open and close,
   * and of what the Harness Adapter's own limits end.
   */
  readonly beside: Stream.Stream<HarnessReport>;
  /** The user's stops, each of the Turn that runs as it is taken. */
  readonly stops: Queue.Dequeue<void>;
  /** Claude Code's query, once it has started its session. */
  readonly started: Deferred.Deferred<StartedQuery>;
  /** Takes Claude Code's query as the Agent SDK started it. */
  readonly opened: (running: AgentQuery) => void;
  /** Times the wait numbered `wait` for the Turn a task's notice opens, as it begins. */
  readonly timeWait: (wait: number) => Effect.Effect<void>;
  /** Takes the mode Claude Code says it is in, as a turn starts and when it changes. */
  readonly modeSeen: (mode: ReportedMode) => void;
  /** Takes each message Claude Code delivers, as it is read. */
  readonly seen: (message: SDKMessage) => void;
  /** Takes Claude Code's id of its conversation at each of its starts, null where none is read. */
  readonly startedOn: (conversationId: string | null) => void;
  /** The reports of a message of Claude Code's, with what they settle of the user's messages. */
  readonly settled: (reports: ReadonlyArray<HarnessReport>) => ReadonlyArray<HarnessReport>;
  /** Whether Claude Code has not read the message of the Turn begun last. */
  readonly firstUnread: () => boolean;
  /**
   * Takes no more input once Claude Code's query has ended; a `MessageNeverRead` for each message
   * it never read, once.
   */
  readonly queryOver: Effect.Effect<ReadonlyArray<HarnessReport>>;
}

const claudeCodeQuery = (
  sdk: AgentSdk,
  start: TurnStart,
  read: () => AsyncIterable<SDKUserMessage>,
  translation: Translation,
  controls: TurnControls,
  conversation: ReturnType<typeof conversationOptions>,
  onRefusedPlace: () => void,
): Stream.Stream<HarnessReport> => {
  const { canUseTool, firstUnread, modeSeen, opened, queryOver } = controls;
  const { seen, settled, started, startedOn, stops, timeWait } = controls;
  return Stream.unwrap(
    Effect.gen(function* () {
      const running = yield* sdk.query({
        prompt: read(),
        options: {
          cwd: start.workingFolder,
          ...conversation,
          ...modeOptions(start),
          ...pickedOptions(start.picks),
          canUseTool,
          settingSources: ["user", "project", "local"],
          includePartialMessages: true,
          // A subagent's text and thinking arrive only with `forwardSubagentText`; its tool calls
          // and their results arrive without it (#39).
          forwardSubagentText: true,
          /* Claude Code sends the user's message back under its id (#38), and streams its thinking
             summarized, where under the Agent SDK it streams none; the SDK's `thinking` option
             with a display would pass `--thinking=adaptive` over the user's own setting (#52). */
          extraArgs: { "replay-user-messages": null, "thinking-display": "summarized" },
        },
      });
      opened(running);
      const interrupt = running.interrupt.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Claude Code could not be interrupted.", error.message),
        ),
      );
      yield* Queue.take(stops).pipe(
        Effect.andThen(Effect.forkScoped(interrupt)),
        Effect.forever,
        Effect.forkScoped,
      );
      const declaring = declarationsOf(running);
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
            onRefusedPlace();
          }
          return !refusing;
        }),
        Stream.tap((message) => {
          seen(message);
          const reported = decodeModeReport(message);
          if (Option.isSome(reported)) {
            modeSeen(reported.value.permissionMode);
          }
          if (message.type !== "system" || message.subtype !== "init") {
            return Effect.void;
          }
          const conversationId = Option.match(decodeStartedSession(message), {
            onNone: () => null,
            onSome: (init) => init.session_id,
          });
          startedOn(conversationId);
          return Deferred.succeed(started, { ...running, conversationId });
        }),
        Stream.flatMap((message) => {
          const read = settled(translation.read(message, firstUnread()));
          const reports = declaring(
            message,
            withTitleRead(sdk, start, translation.takeTitleToRead(), read),
          );
          const wait = translation.tasks.takeWaitBegun();
          return wait === null
            ? reports
            : Stream.concat(Stream.fromEffectDrain(timeWait(wait)), reports);
        }),
        Stream.catch((error) => {
          if (translation.isStopped) {
            return Stream.fromEffectDrain(
              Effect.logWarning("Claude Code failed after the user stopped it.", error.message),
            );
          }
          return translation.idle && !firstUnread()
            ? Stream.fromEffectDrain(
                Effect.logWarning("Claude Code failed while it ran no Turn.", error.message),
              )
            : Stream.concat(
                Stream.fromIterableEffect(queryOver),
                keptBackOrFailed(translation, error.message, firstUnread()),
              );
        }),
      );
    }),
  ).pipe(
    Stream.catch((error) => Stream.concat(Stream.fromIterableEffect(queryOver), notStarted(error))),
  );
};

/**
 * Claude Code's stream as the Agent SDK runs it, translated into reports of the Harness Contract.
 * Where Claude Code refuses the place its start names, the first Turn goes on in a new Harness
 * Conversation; a new conversation gets the Session's title. An interrupt waits on none before.
 */
export const claudeCodeTurn = (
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
    Effect.andThen(
      Effect.logWarning(
        "Claude Code refused to resume its conversation at the place named; the Turn goes on in a new conversation.",
        { conversation: start.resume?.conversationId, place: start.resume?.resumeAt },
      ),
      Effect.sync(() => translation.startsAfresh()),
    ),
  ).pipe(Stream.concat(query(conversationOptions({ ...start, resume: null }))));
  return query(conversationOptions(start)).pipe(
    Stream.concat(
      Stream.suspend(() => (refused && !translation.isStopped ? afresh : Stream.empty)),
    ),
    Stream.merge(controls.beside, { haltStrategy: "left" }),
    Stream.concat(
      Stream.suspend(() => {
        const firstUnread = controls.firstUnread();
        return Stream.fromIterableEffect(
          Effect.map(controls.queryOver, (reports) => [
            ...reports,
            ...translation.queryEnded(firstUnread),
          ]),
        );
      }),
    ),
  );
};

import { getSessionInfo, query, renameSession } from "@anthropic-ai/claude-agent-sdk";
import type {
  EffortLevel,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type { AdapterHost, EnvironmentMark } from "@dm-bench/core/host";
import { Data, Duration, Effect, Option, Schema, Stream } from "effect";
import type { Scope } from "effect";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { SettableMode } from "./modes.ts";
import { orphanGuard, spawnGuarded } from "./orphan-guard.ts";

/** The Agent SDK or Claude Code failed, in its own words. */
export class AgentSdkFailed extends Data.TaggedError("AgentSdkFailed")<{
  readonly message: string;
}> {}

/**
 * Claude Code's query closed before Claude Code answered a call that sets what it goes on with;
 * the words are the Agent SDK's, and none is an answer of Claude Code's.
 */
export class AgentQueryClosed extends Data.TaggedError("AgentQueryClosed")<{
  readonly message: string;
}> {}

/** No `claude` is on the search path, so Claude Code is not installed or cannot be found. */
export class ClaudeMissing extends Data.TaggedError("ClaudeMissing")<{
  readonly searched: ReadonlyArray<string>;
  /** The Host's environment as the search read it, when the search was handed a way to read it. */
  readonly searchedAt: EnvironmentMark | null;
}> {}

type MarkReader = () => EnvironmentMark | null;

/** The options of a query; which Claude Code runs is the Agent SDK's to find. */
type QueryOptions = Omit<Options, "pathToClaudeCodeExecutable" | "spawnClaudeCodeProcess">;

export interface QueryParams {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  readonly options: QueryOptions;
}

/** A query of one prompt, which Claude Code answers once and ends, as `claude -p` runs one. */
export interface OnceParams {
  readonly prompt: string;
  readonly options: QueryOptions;
}

/** One of Claude Code's conversations, in the folder it worked in. */
interface ConversationParams {
  /** Claude Code's id of the conversation. */
  readonly sessionId: string;
  /** The folder the conversation worked in, in whose project Claude Code keeps it. */
  readonly dir: string;
}

/** A name to write into one of Claude Code's conversations. */
interface RenameParams extends ConversationParams {
  /** The name, which Claude Code shows where it lists its conversations. */
  readonly title: string;
}

const decodeTitleKept = Schema.decodeUnknownOption(
  Schema.Struct({ customTitle: Schema.optional(Schema.String) }),
);

/**
 * A command Claude Code takes as `/name` at the start of a message. It leaves out `builtin` for a
 * command of the user's, a project's, a plugin's or an MCP server's; a command with no description
 * or hint is taken, though the Agent SDK's types give every command both.
 */
export const ClaudeCodeCommand = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  argumentHint: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  builtin: Schema.optionalKey(Schema.Boolean),
});
export type ClaudeCodeCommand = typeof ClaudeCodeCommand.Type;

/** What the Harness Adapter reads of Claude Code's start-up answer. */
export const StartUpAnswer = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      value: Schema.String,
      displayName: Schema.String,
      /** The Model's thinking levels. */
      supportedEffortLevels: Schema.optionalKey(Schema.Array(Schema.String)),
      supportsAutoMode: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  commands: Schema.optionalKey(Schema.Array(ClaudeCodeCommand)),
});
export type StartUpAnswer = typeof StartUpAnswer.Type;

const decodeStartUp = (answer: unknown) =>
  Schema.decodeUnknownEffect(StartUpAnswer)(answer).pipe(
    Effect.mapError(
      (issue) => new AgentSdkFailed({ message: `Claude Code's start-up answer: ${issue.message}` }),
    ),
  );

/** A query of Claude Code that runs: what it delivers, and the calls it takes meanwhile. */
export interface AgentQuery {
  /**
   * Claude Code's start-up answer once it has given it, which it does as it starts, before
   * its first message; none before, and none when it gave none that is read.
   */
  readonly startUpAnswer: Effect.Effect<Option.Option<StartUpAnswer>>;
  readonly messages: Stream.Stream<SDKMessage, AgentSdkFailed>;
  /**
   * Interrupts what Claude Code does, as a user's stop does: Claude Code records in its
   * conversation that the user interrupted, and delivers a result.
   */
  readonly interrupt: Effect.Effect<void, AgentSdkFailed>;
  /**
   * Sets the mode Claude Code goes on in, as on an approved plan. Claude Code refuses a mode
   * its process was not started with the option for, such as `bypassPermissions`.
   */
  readonly setPermissionMode: (
    mode: SettableMode,
  ) => Effect.Effect<void, AgentSdkFailed | AgentQueryClosed>;
  /** Sets the Model Claude Code answers the next messages with, by Claude Code's name of it. */
  readonly setModel: (model: string) => Effect.Effect<void, AgentSdkFailed | AgentQueryClosed>;
  /**
   * Sets Claude Code's flag settings, which sit above the user's own: its effort level, the
   * thinking level, for the next messages.
   */
  readonly applyFlagSettings: (settings: {
    readonly effortLevel: EffortLevel;
  }) => Effect.Effect<void, AgentSdkFailed | AgentQueryClosed>;
  /**
   * Whether the `claude` on the search path is now another program than the one the query's
   * process was started from, by its real path, its file's number, its size and its time of
   * change; false where either cannot be read.
   */
  readonly programReplaced: Effect.Effect<boolean>;
  /**
   * Stops one of Claude Code's tasks, by Claude Code's id of it: Claude Code ends it and reports
   * it as stopped, and leaves its turn and its other tasks running.
   */
  readonly stopTask: (taskId: string) => Effect.Effect<void, AgentSdkFailed>;
  /**
   * Names the conversation Claude Code runs, by Claude Code's id of it, where Claude Code lists its
   * conversations, also while a turn runs, as a rename by the user. Claude Code refuses an empty
   * title and another conversation's id.
   */
  readonly renameSession: (
    title: string,
    conversationId: string,
  ) => Effect.Effect<void, AgentSdkFailed>;
}

/**
 * The Agent SDK for TypeScript as the Claude Code Harness Adapter uses it; a test plays a
 * recording through it.
 */
export interface AgentSdk {
  /** Starts Claude Code on a query; closing the scope ends Claude Code. */
  readonly query: (
    params: QueryParams,
  ) => Effect.Effect<AgentQuery, AgentSdkFailed | ClaudeMissing, Scope.Scope>;
  /**
   * Starts Claude Code in a working folder with no message, so that it spends no usage, takes
   * its start-up answer and ends it as a query is ended; interrupting it ends Claude Code the
   * same way.
   */
  readonly startUp: (
    workingFolder: string,
  ) => Effect.Effect<StartUpAnswer, AgentSdkFailed | ClaudeMissing>;
  /**
   * Starts Claude Code on one prompt, as `claude -p` runs it: the messages Claude Code delivers
   * for it, until it ends; closing the scope ends Claude Code, also while it starts.
   */
  readonly queryOnce: (
    params: OnceParams,
  ) => Effect.Effect<
    Stream.Stream<SDKMessage, AgentSdkFailed>,
    AgentSdkFailed | ClaudeMissing,
    Scope.Scope
  >;
  /**
   * Writes a name into one of Claude Code's conversations, as Claude Code's own `/rename`
   * names it: the Agent SDK appends the title to the conversation's file, with no process of
   * Claude Code's. It fails when Claude Code keeps no such conversation for the folder.
   */
  readonly renameSession: (params: RenameParams) => Effect.Effect<void, AgentSdkFailed>;
  /**
   * Reads the title Claude Code keeps for one of its conversations, as its own `/rename` or a
   * name written into it set it, from the conversation's file, with no process of Claude Code's;
   * null when it keeps none, or no such conversation.
   */
  readonly readTitle: (params: ConversationParams) => Effect.Effect<string | null, AgentSdkFailed>;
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

const installedClaude = (searchPath: () => string | undefined, markNow: MarkReader) =>
  Effect.suspend(() => {
    const searchedAt = markNow();
    const searched = (searchPath() ?? "").split(delimiter).filter((folder) => folder.length > 0);
    const found = searched.map((folder) => join(folder, "claude")).find(isExecutable);
    return found === undefined
      ? Effect.fail(new ClaudeMissing({ searched, searchedAt }))
      : Effect.succeed(found);
  });

interface InstalledProgram {
  readonly file: string;
  readonly inode: number;
  readonly bytes: number;
  readonly writtenAt: number;
}

// An update of Claude Code points the installed link to a new file, or writes a new program under
// the old file's name (#90).
const programAt = (executable: string): Effect.Effect<InstalledProgram | undefined> =>
  Effect.gen(function* () {
    const file = yield* Effect.tryPromise(() => realpath(executable));
    const stats = yield* Effect.tryPromise(() => stat(file));
    return { file, inode: stats.ino, bytes: stats.size, writtenAt: stats.mtimeMs };
  }).pipe(Effect.orElseSucceed(() => undefined));

const executableAt = (file: string) =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

const programOnSearchPath = (searchPath: () => string | undefined) =>
  Effect.promise(async () => {
    const folders = (searchPath() ?? "").split(delimiter).filter((folder) => folder.length > 0);
    for (const folder of folders) {
      const file = join(folder, "claude");
      if (await executableAt(file)) {
        return file;
      }
    }
    return undefined;
  }).pipe(Effect.flatMap((found) => (found === undefined ? Effect.undefined : programAt(found))));

// The Agent SDK's words for a query that closed before Claude Code answered a call, which Orca
// tells apart from Claude Code's refusal (#90).
const queryClosedWords = "Query closed before response received";

const settingFailed = (cause: unknown) =>
  cause instanceof Error && cause.message === queryClosedWords
    ? new AgentQueryClosed({ message: cause.message })
    : failed(cause);

// The Agent SDK signals Claude Code's process about two seconds after its query closes (#40).
export const processGrace = Duration.seconds(5);

/** How long the end of a process group just killed is waited for. */
export const afterTheKill = Duration.seconds(1);

const stderrCharactersKept = 4000;

const running = (started: ChildProcessWithoutNullStreams) =>
  started.exitCode === null && started.signalCode === null;

const tryKillProcessGroup = (pid: number): void => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
};

const claudeProcess = () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  let stderr = "";
  const start = (options: SpawnOptions) => {
    const started = spawnGuarded(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
    });
    started.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-stderrCharactersKept);
    });
    // Node emits `error` on a child aborted through its `signal` option, and throws an `error`
    // no listener takes (https://nodejs.org/api/child_process.html#event-error,
    // https://nodejs.org/api/events.html#error-events).
    started.on("error", () => {});
    child = started;
    return started;
  };
  const ended = Effect.callback<void>((resume) => {
    const started = child;
    if (started === undefined || !running(started)) {
      resume(Effect.void);
      return;
    }
    const onExit = () => resume(Effect.void);
    started.once("exit", onExit);
    return Effect.sync(() => started.off("exit", onExit));
  });
  const killGroup = Effect.sync(() => {
    const pid = child?.pid;
    if (pid === undefined) {
      return;
    }
    tryKillProcessGroup(pid);
    orphanGuard().release(pid);
  });
  const awaitEnd = Effect.flatMap(Effect.timeoutOption(ended, processGrace), (done) =>
    Option.isSome(done)
      ? killGroup
      : Effect.andThen(killGroup, Effect.timeoutOption(ended, afterTheKill)),
  ).pipe(Effect.asVoid);
  return { start, awaitEnd, stderr: () => stderr.trim() };
};

// Agent SDK 0.3.357 sends `rename_session` through a method of the query its types do not declare,
// `renameSession(title, sessionId, source = "host")`, which Orca calls too (#91).
type RenamingQuery = Query & {
  readonly renameSession?: (title: string, sessionId: string) => Promise<void>;
};

const renameOn = (running: RenamingQuery, title: string, conversationId: string) =>
  running.renameSession === undefined
    ? Promise.reject(new Error("This Agent SDK's query has no renameSession."))
    : running.renameSession(title, conversationId);

const canUseToolShadowed = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED";

/** The function a warning's stack trace starts above, as `process.emitWarning` takes it. */
type WarningCtor = NonNullable<NodeJS.EmitWarningOptions["ctor"]>;

// Under `bypassPermissions` Claude Code still asks through `canUseTool` for its own ask rules
// and for AskUserQuestion, as the recordings `full-access-ask.jsonl` and
// `question-answered.jsonl` show (#45, #46).
const withoutShadowedWarning = <A>(start: () => A): A => {
  // oxlint-disable-next-line typescript/unbound-method -- kept only to be put back as it was
  const emitWarning = process.emitWarning;
  const passOn = emitWarning.bind(process);
  process.emitWarning = (
    warning: string | Error,
    typeOrOptions?: string | WarningCtor | NodeJS.EmitWarningOptions,
    codeOrCtor?: string | WarningCtor,
    ctor?: WarningCtor,
  ): void => {
    if (typeof typeOrOptions === "object") {
      if (typeOrOptions.code !== canUseToolShadowed) {
        passOn(warning, typeOrOptions);
      }
    } else if (typeof typeOrOptions === "function") {
      passOn(warning, typeOrOptions);
    } else if (typeof codeOrCtor === "function") {
      passOn(warning, typeOrOptions, codeOrCtor);
    } else if (codeOrCtor !== canUseToolShadowed) {
      passOn(warning, typeOrOptions, codeOrCtor, ctor);
    }
  };
  try {
    return start();
  } finally {
    process.emitWarning = emitWarning;
  }
};

const startQuery = (searchPath: () => string | undefined, markNow: MarkReader) =>
  Effect.fnUntraced(function* (params: QueryParams | OnceParams) {
    const executable = yield* installedClaude(searchPath, markNow);
    const startedFrom = yield* programAt(executable);
    const claude = claudeProcess();
    const running = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          withoutShadowedWarning(() =>
            query({
              prompt: params.prompt,
              options: {
                ...params.options,
                pathToClaudeCodeExecutable: executable,
                spawnClaudeCodeProcess: claude.start,
              },
            }),
          ),
        catch: failed,
      }),
      (running) =>
        Effect.andThen(
          Effect.sync(() => running.close()),
          claude.awaitEnd,
        ),
    );
    // The Agent SDK sees no standard error of a Claude Code the Harness Adapter started (#40).
    const withStderr = (cause: unknown) => {
      const error = failed(cause);
      const stderr = claude.stderr();
      return stderr.length === 0
        ? error
        : new AgentSdkFailed({ message: `${error.message}\n${stderr}` });
    };
    let startedUp = Option.none<StartUpAnswer>();
    running.initializationResult().then(
      (answer) => {
        startedUp = Schema.decodeOption(StartUpAnswer)(answer);
      },
      () => {},
    );
    const agentQuery: AgentQuery = {
      startUpAnswer: Effect.sync(() => startedUp),
      messages: Stream.fromAsyncIterable(running, withStderr),
      interrupt: Effect.tryPromise({ try: () => running.interrupt(), catch: failed }).pipe(
        Effect.asVoid,
      ),
      setPermissionMode: (mode: SettableMode) =>
        Effect.tryPromise({
          try: () => running.setPermissionMode(mode),
          catch: settingFailed,
        }).pipe(Effect.asVoid),
      setModel: (model: string) =>
        Effect.tryPromise({ try: () => running.setModel(model), catch: settingFailed }),
      applyFlagSettings: ({ effortLevel }) =>
        Effect.tryPromise({
          try: () => running.applyFlagSettings({ effortLevel }),
          catch: settingFailed,
        }),
      programReplaced: Effect.map(
        programOnSearchPath(searchPath),
        (now) =>
          startedFrom !== undefined && now !== undefined && !isDeepStrictEqual(now, startedFrom),
      ),
      stopTask: (taskId: string) =>
        Effect.tryPromise({ try: () => running.stopTask(taskId), catch: failed }),
      renameSession: (title: string, conversationId: string) =>
        Effect.tryPromise({
          try: () => renameOn(running, title, conversationId),
          catch: failed,
        }).pipe(Effect.asVoid),
    };
    return {
      agentQuery,
      awaitStartUp: Effect.tryPromise({
        try: () => running.initializationResult(),
        catch: withStderr,
      }).pipe(Effect.flatMap(decodeStartUp)),
    };
  });

const promptOfNoMessageOpenUntilScopeCloses = Effect.gen(function* () {
  const { promise: closed, resolve: close } = Promise.withResolvers<void>();
  yield* Effect.addFinalizer(() => Effect.sync(close));
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await closed;
    yield* [];
  }
  return prompt();
});

/**
 * The real Agent SDK, on the user's installed Claude Code as found on `searchPath()` when a query
 * starts, never the copy the Agent SDK bundles. Closing a query's scope ends Claude Code in a
 * limited time and kills what it started that outlived it, as does killing the Host.
 */
export const agentSdkSearching = (
  searchPath: () => string | undefined,
  markNow: MarkReader = () => null,
): AgentSdk => {
  const start = startQuery(searchPath, markNow);
  return {
    query: (params) => Effect.map(start(params), ({ agentQuery }) => agentQuery),
    queryOnce: (params) => Effect.map(start(params), ({ agentQuery }) => agentQuery.messages),
    renameSession: ({ dir, sessionId, title }) =>
      Effect.tryPromise({
        try: () => renameSession(sessionId, title, { dir }),
        catch: failed,
      }),
    readTitle: ({ dir, sessionId }) =>
      Effect.tryPromise({
        try: () => getSessionInfo(sessionId, { dir }),
        catch: failed,
      }).pipe(
        Effect.map((info) =>
          Option.match(decodeTitleKept(info), {
            onNone: () => null,
            onSome: ({ customTitle }) => customTitle ?? null,
          }),
        ),
      ),
    startUp: (workingFolder) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { awaitStartUp } = yield* start({
            prompt: yield* promptOfNoMessageOpenUntilScopeCloses,
            options: { cwd: workingFolder },
          });
          return yield* awaitStartUp;
        }),
      ),
  };
};

const onceMoreWhenMissing = <A, R>(
  host: AdapterHost,
  start: () => Effect.Effect<A, AgentSdkFailed | ClaudeMissing, R>,
): Effect.Effect<A, AgentSdkFailed | ClaudeMissing, R> =>
  Effect.suspend(() => {
    const before = host.environmentMark();
    return start().pipe(
      Effect.catchTag("ClaudeMissing", (missing) =>
        Effect.andThen(host.refreshEnvironment(missing.searchedAt ?? before), start),
      ),
    );
  });

/**
 * The Agent SDK that, when a query or a start-up finds no `claude`, has the Host refresh its
 * environment and looks once more before it reports Claude Code missing.
 */
export const refreshingWhenMissing = (sdk: AgentSdk, host: AdapterHost): AgentSdk => ({
  ...sdk,
  query: (params) => onceMoreWhenMissing(host, () => sdk.query(params)),
  startUp: (workingFolder) => onceMoreWhenMissing(host, () => sdk.startUp(workingFolder)),
});

/** The real Agent SDK, on the user's installed Claude Code, as found on the Host's `PATH`. */
export const agentSdkOn = (host: AdapterHost): AgentSdk =>
  agentSdkSearching(() => process.env["PATH"], host.environmentMark);

/** The real Agent SDK, on the user's installed Claude Code, as found on the `PATH`. */
export const agentSdk: AgentSdk = agentSdkSearching(() => process.env["PATH"]);

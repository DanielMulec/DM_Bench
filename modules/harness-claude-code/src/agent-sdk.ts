/**
 * The Agent SDK for TypeScript as the Claude Code Harness Adapter uses it: one call that
 * starts Claude Code with a prompt, and on the query it started, Claude Code's start-up
 * answer, the messages Claude Code delivers and the calls the Harness Adapter makes to it
 * while it runs; one call that takes Claude Code's start-up answer without a message; and one
 * call that starts Claude Code on one prompt that it answers once, as `claude -p` does; and
 * one call that writes a name into one of Claude Code's conversations, with no process of
 * Claude Code's. The tests feed recorded messages and start-up answers in and take the calls
 * at this boundary, so that the rest of the Harness Adapter runs as it does with the real
 * Claude Code.
 */
import { query, renameSession } from "@anthropic-ai/claude-agent-sdk";
import type {
  Options,
  SDKMessage,
  SDKUserMessage,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { Data, Duration, Effect, Option, Schema, Stream } from "effect";
import type { Scope } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

import type { SettableMode } from "./modes.ts";
import { orphanGuard } from "./orphan-guard.ts";

/** The Agent SDK or Claude Code failed, in its own words. */
export class AgentSdkFailed extends Data.TaggedError("AgentSdkFailed")<{
  readonly message: string;
}> {}

/** No `claude` is on the search path, so Claude Code is not installed or cannot be found. */
export class ClaudeMissing extends Data.TaggedError("ClaudeMissing")<{
  /** The folders that were searched. */
  readonly searched: ReadonlyArray<string>;
}> {}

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

/** A name to write into one of Claude Code's conversations. */
interface RenameParams {
  /** Claude Code's id of the conversation. */
  readonly sessionId: string;
  /** The name, which Claude Code shows where it lists its conversations. */
  readonly title: string;
  /** The folder the conversation worked in, in whose project Claude Code keeps it. */
  readonly dir: string;
}

/**
 * What the Harness Adapter reads of Claude Code's start-up answer: the Models it offers, each
 * with Claude Code's own id and name of it, its thinking levels (Claude Code's effort levels)
 * and whether it reports that it can run Claude Code's auto mode. It is checked where it
 * enters, and the rest of the answer, such as the account, is left out there.
 */
export const StartUpAnswer = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      value: Schema.String,
      displayName: Schema.String,
      supportedEffortLevels: Schema.optionalKey(Schema.Array(Schema.String)),
      supportsAutoMode: Schema.optionalKey(Schema.Boolean),
    }),
  ),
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
  /** The messages Claude Code delivers, in their order. */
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
  readonly setPermissionMode: (mode: SettableMode) => Effect.Effect<void, AgentSdkFailed>;
}

export interface AgentSdk {
  /** Starts Claude Code on a query; closing the scope ends Claude Code. */
  readonly query: (
    params: QueryParams,
  ) => Effect.Effect<AgentQuery, AgentSdkFailed | ClaudeMissing, Scope.Scope>;
  /**
   * Starts Claude Code with no message, so that it spends no usage, takes its start-up
   * answer and ends it as a query is ended; interrupting it ends Claude Code the same way.
   */
  readonly startUp: Effect.Effect<StartUpAnswer, AgentSdkFailed | ClaudeMissing>;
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

/**
 * The user's installed `claude`, as found on the search path, read when a query starts; never
 * the copy the SDK bundles.
 */
const installedClaude = (searchPath: () => string | undefined) =>
  Effect.suspend(() => {
    const searched = (searchPath() ?? "").split(delimiter).filter((folder) => folder.length > 0);
    const found = searched.map((folder) => join(folder, "claude")).find(isExecutable);
    return found === undefined
      ? Effect.fail(new ClaudeMissing({ searched }))
      : Effect.succeed(found);
  });

/**
 * How long Claude Code is given to end once its query is closed; the Agent SDK itself gives
 * it about two seconds before it signals the process.
 */
const processGrace = Duration.seconds(5);

// How much of what Claude Code writes to its standard error is kept for a failure's words.
const stderrKept = 4000;

const running = (started: ChildProcessWithoutNullStreams) =>
  started.exitCode === null && started.signalCode === null;

/**
 * Claude Code's process, started by the Harness Adapter itself so that it knows when the
 * process has ended. It runs in a process group of its own, so that what it started ends
 * with it when it has to be killed, and the guard of the Host's run watches that group from
 * its start until it is gone, so that it ends also when the Host is killed.
 */
const claudeProcess = () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  let stderr = "";
  const start = (options: SpawnOptions) => {
    // The guard runs before Claude Code does, and is told of its group in the same step as
    // it starts.
    const guard = orphanGuard();
    const started = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    started.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-stderrKept);
    });
    // The abort of the forwarded signal ends the process; the error it raises says no more.
    started.on("error", () => {});
    if (started.pid !== undefined) {
      guard.watch(started.pid);
    }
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
  // Kills what is left of the process group: Claude Code, if it still runs, and whatever it
  // started that did not end with it. A group that is gone already is left as it is. The
  // guard no longer watches the group then.
  const killGroup = Effect.sync(() => {
    const pid = child?.pid;
    if (pid === undefined) {
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // No process of the group is left.
    }
    orphanGuard().release(pid);
  });
  // Waits a limited time for the process to end, kills it with what it started then, and
  // kills whatever it started that outlived it.
  const awaitEnd = Effect.flatMap(Effect.timeoutOption(ended, processGrace), (done) =>
    Option.isSome(done)
      ? killGroup
      : Effect.andThen(killGroup, Effect.timeoutOption(ended, Duration.seconds(1))),
  ).pipe(Effect.asVoid);
  return { start, awaitEnd, stderr: () => stderr.trim() };
};

// The code of the warning the Agent SDK gives as a query starts with `canUseTool` under
// `bypassPermissions`: that Claude Code will not ask through `canUseTool`.
const canUseToolShadowed = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED";

// The function a warning's stack trace starts above, as `process.emitWarning` takes it.
type WarningCtor = NonNullable<NodeJS.EmitWarningOptions["ctor"]>;

/**
 * Runs `start` without the Agent SDK's warning that `canUseTool` is shadowed, which it gives
 * synchronously as a query starts; every other warning goes out. The warning is wrong for DM
 * Bench: under `bypassPermissions` Claude Code still asks through `canUseTool` for its own ask
 * rules and for AskUserQuestion (the recordings `full-access-ask.jsonl` and
 * `question-answered.jsonl`), so `canUseTool` stays.
 */
const withoutShadowedWarning = <A>(start: () => A): A => {
  // oxlint-disable-next-line typescript/unbound-method -- kept only to be put back as it was
  const emitWarning = process.emitWarning;
  const passOn = emitWarning.bind(process);
  // Each form `process.emitWarning` takes, passed on as it came; the code is in the options
  // or the third argument.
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

// Starts the user's installed Claude Code on a query, tracked from its start, so that closing
// the scope ends it within a limited time, also while it starts; with the query, the wait for
// its start-up answer.
const startQuery = (searchPath: () => string | undefined) =>
  Effect.fnUntraced(function* (params: QueryParams | OnceParams) {
    const executable = yield* installedClaude(searchPath);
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
      // Closing the query ends Claude Code's input, and the Agent SDK signals the process
      // after a short grace; the Harness Adapter waits until the process has ended.
      (running) =>
        Effect.andThen(
          Effect.sync(() => running.close()),
          claude.awaitEnd,
        ),
    );
    // A failure is told in the Agent SDK's words, with what Claude Code wrote to its
    // standard error, which the Agent SDK does not see when the Adapter starts Claude Code.
    const withStderr = (cause: unknown) => {
      const error = failed(cause);
      const stderr = claude.stderr();
      return stderr.length === 0
        ? error
        : new AgentSdkFailed({ message: `${error.message}\n${stderr}` });
    };
    // The start-up answer is taken as the Agent SDK resolves it, before it delivers the
    // message that follows it; one that does not fit is not read.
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
        Effect.tryPromise({ try: () => running.setPermissionMode(mode), catch: failed }).pipe(
          Effect.asVoid,
        ),
    };
    return {
      agentQuery,
      awaitStartUp: Effect.tryPromise({
        try: () => running.initializationResult(),
        catch: withStderr,
      }).pipe(Effect.flatMap(decodeStartUp)),
    };
  });

// A prompt that hands Claude Code no message and stays open until the scope closes.
const silentPrompt = Effect.gen(function* () {
  const { promise: closed, resolve: close } = Promise.withResolvers<void>();
  yield* Effect.addFinalizer(() => Effect.sync(close));
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await closed;
    // It ends with no message.
    yield* [];
  }
  return prompt();
});

/**
 * The real Agent SDK, on the user's installed Claude Code, as found on the search path that
 * `searchPath` gives when a query starts.
 */
export const agentSdkSearching = (searchPath: () => string | undefined): AgentSdk => {
  const start = startQuery(searchPath);
  return {
    query: (params) => Effect.map(start(params), ({ agentQuery }) => agentQuery),
    queryOnce: (params) => Effect.map(start(params), ({ agentQuery }) => agentQuery.messages),
    renameSession: ({ dir, sessionId, title }) =>
      Effect.tryPromise({
        try: () => renameSession(sessionId, title, { dir }),
        catch: failed,
      }),
    startUp: Effect.scoped(
      Effect.gen(function* () {
        const { awaitStartUp } = yield* start({ prompt: yield* silentPrompt, options: {} });
        return yield* awaitStartUp;
      }),
    ),
  };
};

/** The real Agent SDK, on the user's installed Claude Code, as found on the `PATH`. */
export const agentSdk: AgentSdk = agentSdkSearching(() => process.env["PATH"]);

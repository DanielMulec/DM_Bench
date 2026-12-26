/**
 * Recordings of the real Claude Code: what the Harness Adapter handed to the Agent SDK and
 * what the Agent SDK delivered, with the time of each line. Played back where the Agent SDK
 * would deliver its messages, a recording lets the real Harness Adapter run without a
 * sign-in; the time between its lines passes on Effect's clock, so that a test moves it.
 *
 * A recording is a JSON Lines file in `recordings/`: `{"about": …}` first, then for each
 * query, one Turn, `{"query": …}` with the conversation it resumed and the mode Claude Code
 * was started in, one `{"t": …, "in": …}` for each message handed in, one `{"t": …, "out": …}`
 * for each message delivered, one
 * `{"t": …, "ask": …, "answer": …}` for each time Claude Code asked whether a tool may run,
 * with the Harness Adapter's answer, and `{"t": …, "answered": …}` where that answer was
 * given, and one `{"t": …, "call": …}` for each call the Harness Adapter made to Claude Code
 * while it ran, such as `"interrupt"`, `t` in milliseconds since the query started. An ask
 * without its `answered` line was answered at once, or never when its answer is null.
 * `recordings/README.md` says how a recording is made.
 */
import type {
  CanUseTool,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Clock, Duration, Effect, Queue, Schema, Stream } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SessionSettings } from "@dm-bench/core/shapes";

import { AgentSdkFailed } from "./agent-sdk.ts";
import type { AgentQuery, AgentSdk, QueryParams } from "./agent-sdk.ts";
import { modeOptions, permissionModes } from "./modes.ts";

/** The folder that holds the recordings. */
export const recordingsFolder = join(import.meta.dirname, "../recordings");

/**
 * The conversation a query resumed, and where, and the mode Claude Code was started in, with
 * whether bypassing its permissions was permitted, as the Harness Adapter handed them in.
 */
const QueryStart = Schema.Struct({
  resume: Schema.NullOr(Schema.String),
  resumeSessionAt: Schema.NullOr(Schema.String),
  permissionMode: Schema.NullOr(Schema.String),
  allowDangerouslySkipPermissions: Schema.Boolean,
});
type QueryStart = typeof QueryStart.Type;

/** A call the Harness Adapter makes to Claude Code while a query runs. */
const Call = Schema.Literals(["interrupt"]);
type Call = typeof Call.Type;

const Line = Schema.Union([
  Schema.Struct({ about: Schema.Unknown }),
  Schema.Struct({ query: QueryStart }),
  Schema.Struct({ t: Schema.Finite, in: Schema.Unknown }),
  Schema.Struct({ t: Schema.Finite, out: Schema.Unknown }),
  Schema.Struct({
    t: Schema.Finite,
    ask: Schema.Struct({
      tool: Schema.String,
      input: Schema.Record(Schema.String, Schema.Unknown),
      toolUseID: Schema.String,
      agentID: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      decisionReason: Schema.optional(Schema.String),
      blockedPath: Schema.optional(Schema.String),
    }),
    answer: Schema.Unknown,
  }),
  Schema.Struct({ t: Schema.Finite, answered: Schema.String }),
  Schema.Struct({ t: Schema.Finite, call: Call }),
]);
type Line = typeof Line.Type;

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Line));

const isMessage = (value: unknown): value is SDKMessage =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const isUserMessage = (value: unknown): value is SDKUserMessage =>
  isMessage(value) && value.type === "user";

// What the Harness Adapter answered: a permission result, or null for no answer.
const isAnswer = (value: unknown): value is PermissionResult | null =>
  value === null ||
  (typeof value === "object" &&
    "behavior" in value &&
    (value.behavior === "allow" || value.behavior === "deny"));

/**
 * What Claude Code asked when it asked whether a tool may run, with what a request shows of
 * it: Claude Code's own sentence, its reason and the path that made it ask, when it gave them.
 */
interface Ask {
  readonly tool: string;
  /** The input of the tool call, as Claude Code gives it. */
  readonly input: Parameters<CanUseTool>[1];
  readonly toolUseID: string;
  readonly agentID?: string;
  readonly title?: string;
  readonly decisionReason?: string;
  readonly blockedPath?: string;
}

/**
 * One line of a recording: the start of a query, or, at its time, a message handed in, a
 * message delivered, what Claude Code asked about a tool with the answer it was given, where
 * that answer was given, by the id of the tool call, or a call the Harness Adapter made to
 * Claude Code.
 */
export type Entry =
  | { readonly query: QueryStart }
  | { readonly t: number; readonly in: SDKUserMessage }
  | { readonly t: number; readonly out: SDKMessage }
  | { readonly t: number; readonly ask: Ask; readonly answer: PermissionResult | null }
  | { readonly t: number; readonly answered: string }
  | { readonly t: number; readonly call: Call };

interface AskShown {
  readonly agentID?: string | undefined;
  readonly title?: string | undefined;
  readonly decisionReason?: string | undefined;
  readonly blockedPath?: string | undefined;
}

// What an ask shows beside its tool call, without the fields Claude Code did not give.
const shownOf = ({ agentID, blockedPath, decisionReason, title }: AskShown) => ({
  ...(agentID === undefined ? null : { agentID }),
  ...(title === undefined ? null : { title }),
  ...(decisionReason === undefined ? null : { decisionReason }),
  ...(blockedPath === undefined ? null : { blockedPath }),
});

const askOf = (ask: Extract<Line, { readonly ask: unknown }>["ask"]): Ask => ({
  tool: ask.tool,
  input: ask.input,
  toolUseID: ask.toolUseID,
  ...shownOf(ask),
});

const entryOf = (line: Line): ReadonlyArray<Entry> => {
  if ("query" in line) {
    return [{ query: line.query }];
  }
  if ("call" in line) {
    return [{ t: line.t, call: line.call }];
  }
  if ("answered" in line) {
    return [{ t: line.t, answered: line.answered }];
  }
  if ("in" in line && isUserMessage(line.in)) {
    return [{ t: line.t, in: line.in }];
  }
  if ("out" in line && isMessage(line.out)) {
    return [{ t: line.t, out: line.out }];
  }
  if ("ask" in line && isAnswer(line.answer)) {
    return [{ t: line.t, ask: askOf(line.ask), answer: line.answer }];
  }
  return [];
};

/** The entries of the recording with that name. */
export const readRecording = (name: string): ReadonlyArray<Entry> =>
  readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => entryOf(decodeLine(line)));

/** The messages the recording with that name was handed, one for each Turn, in their order. */
export const recordedMessages = (name: string): ReadonlyArray<string> =>
  readRecording(name).flatMap((entry) =>
    "in" in entry && typeof entry.in.message.content === "string" ? [entry.in.message.content] : [],
  );

// A message as delivered, with what the recording took from the Harness Adapter, the ids of
// the messages handed in and the texts of its answers, replaced by what it takes now.
const withReplaced = (message: SDKMessage, replaced: ReadonlyMap<string, string>): SDKMessage => {
  let text = JSON.stringify(message);
  for (const [recorded, now] of replaced) {
    text = text.replaceAll(JSON.stringify(recorded).slice(1, -1), JSON.stringify(now).slice(1, -1));
  }
  const parsed: unknown = JSON.parse(text);
  return isMessage(parsed) ? parsed : message;
};

const answerText = (answer: PermissionResult | null): string | undefined =>
  answer?.behavior === "deny" ? answer.message : undefined;

type Played = Exclude<Entry, { readonly query: QueryStart }>;

interface RecordedQuery {
  readonly start: QueryStart;
  readonly entries: ReadonlyArray<Played>;
}

// The queries of a recording, each with the lines that follow its start. A line before the
// first start belongs to no query, and the recording is refused whole.
const queriesOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<RecordedQuery> =>
  entries.reduce<Array<{ start: QueryStart; entries: Array<Played> }>>((queries, entry) => {
    if ("query" in entry) {
      queries.push({ start: entry.query, entries: [] });
      return queries;
    }
    const last = queries.at(-1);
    if (last === undefined) {
      throw new Error(
        `A recording's line comes before its first query line: ${JSON.stringify(entry)}`,
      );
    }
    last.entries.push(entry);
    return queries;
  }, []);

const startOf = (options: {
  readonly resume?: string | undefined;
  readonly resumeSessionAt?: string | undefined;
  readonly permissionMode?: string | undefined;
  readonly allowDangerouslySkipPermissions?: boolean | undefined;
}): QueryStart => ({
  resume: options.resume ?? null,
  resumeSessionAt: options.resumeSessionAt ?? null,
  permissionMode: options.permissionMode ?? null,
  allowDangerouslySkipPermissions: options.allowDangerouslySkipPermissions ?? false,
});

/**
 * What a Session is set to for the recording's first query to play: the settings under which
 * the Harness Adapter starts Claude Code in the mode the recording was made in. Under Plan,
 * every Permission Mode but Full access starts Claude Code alike; the first of them is given.
 */
export const recordedSettings = (name: string): SessionSettings => {
  const first = queriesOf(readRecording(name))[0]?.start;
  const fits = (settings: SessionSettings) => {
    const started = startOf(modeOptions(settings));
    return (
      started.permissionMode === first?.permissionMode &&
      started.allowDangerouslySkipPermissions === first.allowDangerouslySkipPermissions
    );
  };
  const found = [false, true]
    .flatMap((plan) =>
      permissionModes.map((permissionMode) => new SessionSettings({ permissionMode, plan })),
    )
    .find(fits);
  if (found === undefined) {
    throw new Error(`The recording ${name} was made in a mode DM Bench does not start.`);
  }
  return found;
};

/**
 * An Agent SDK that plays the recording with that name: a query plays the recorded query
 * that resumed the same conversation at the same place, with Claude Code started in the same
 * mode, and fails when the recording has no such query. It reads each message handed in
 * where the recording took one and fails when that message is not the recorded one, asks the Harness Adapter about a tool where Claude
 * Code asked, waits for its answer where the recording took it and fails when the answer is
 * not the recorded one, waits for the Harness Adapter's call where the recording holds one,
 * and delivers the recorded messages at their times. As Claude Code does, an interrupt and
 * the query's end give up every ask still waiting for its answer; beside that, a call the
 * recording does not hold changes nothing in what it delivers.
 */
export const replayRecording = (name: string): AgentSdk => {
  const queries = queriesOf(readRecording(name));
  return {
    query: Effect.fnUntraced(function* ({ options, prompt }: QueryParams) {
      const start = startOf(options);
      const entries = queries.find(
        (recorded) => JSON.stringify(recorded.start) === JSON.stringify(start),
      )?.entries;
      if (entries === undefined) {
        return yield* new AgentSdkFailed({
          message: `The recording ${name} has no query that resumes ${JSON.stringify(start)}.`,
        });
      }
      const calls = yield* Queue.unbounded<Call>();
      const handedIn = prompt[Symbol.asyncIterator]();
      const replaced = new Map<string, string>();
      const replace = (recorded: string | undefined, now: string | undefined) => {
        if (recorded !== undefined && now !== undefined && recorded !== now) {
          replaced.set(recorded, now);
        }
      };
      let played = 0;
      // Takes the next message handed in where the recording took one.
      const take = (recorded: SDKUserMessage) =>
        Effect.flatMap(
          Effect.promise(() => handedIn.next()),
          (next): Effect.Effect<void, AgentSdkFailed> => {
            const message = next.done === true ? undefined : next.value;
            if (
              JSON.stringify(message?.message.content) !== JSON.stringify(recorded.message.content)
            ) {
              return Effect.fail(
                new AgentSdkFailed({
                  message: `The recording took ${JSON.stringify(recorded.message.content)} and was handed ${JSON.stringify(message?.message.content)}.`,
                }),
              );
            }
            return Effect.sync(() => replace(recorded.uuid, message?.uuid));
          },
        );
      // The asks whose answer the recording took later, by the id of their tool call.
      const answeredLater = new Set(
        entries.flatMap((entry) => ("answered" in entry ? [entry.answered] : [])),
      );
      // The asks that wait for the Harness Adapter's answer, by the id of their tool call.
      const asking = new Map<
        string,
        {
          readonly recorded: { readonly ask: Ask; readonly answer: PermissionResult | null };
          readonly answer: Promise<PermissionResult | null>;
          readonly abort: AbortController;
        }
      >();
      // Claude Code gives up the asks that wait, as on an interrupt.
      const giveUpAsks = Effect.sync(() => {
        for (const waiting of asking.values()) {
          waiting.abort.abort();
        }
      });
      yield* Effect.addFinalizer(() => giveUpAsks);
      // Asks the Harness Adapter what Claude Code asked it where the recording did.
      const ask = (recorded: { readonly ask: Ask; readonly answer: PermissionResult | null }) =>
        Effect.suspend(() => {
          const { canUseTool } = options;
          if (canUseTool === undefined) {
            return Effect.fail(
              new AgentSdkFailed({
                message: `The recording asked about ${recorded.ask.tool} and the Harness Adapter gave no way to answer.`,
              }),
            );
          }
          const { input, tool, toolUseID, ...shown } = recorded.ask;
          const abort = new AbortController();
          const answer = canUseTool(tool, input, {
            ...shown,
            signal: abort.signal,
            toolUseID,
            requestId: toolUseID,
          });
          asking.set(toolUseID, { recorded, answer, abort });
          // An ask recorded without an answer was never answered before the query ended.
          return answeredLater.has(toolUseID) || recorded.answer === null
            ? Effect.void
            : answered(toolUseID);
        });
      // Takes the Harness Adapter's answer to the ask about that tool call.
      const answered = (toolUseId: string) =>
        Effect.suspend(() => {
          const waiting = asking.get(toolUseId);
          if (waiting === undefined) {
            return Effect.fail(
              new AgentSdkFailed({
                message: `The recording took an answer about ${toolUseId} before Claude Code asked.`,
              }),
            );
          }
          const { recorded } = waiting;
          return Effect.flatMap(
            Effect.promise(() => waiting.answer),
            (answer): Effect.Effect<void, AgentSdkFailed> => {
              asking.delete(toolUseId);
              return answer?.behavior === recorded.answer?.behavior
                ? Effect.sync(() => replace(answerText(recorded.answer), answerText(answer)))
                : Effect.fail(
                    new AgentSdkFailed({
                      message: `The recording was answered ${recorded.answer?.behavior ?? "nothing"} on ${recorded.ask.tool} and is answered ${answer?.behavior ?? "nothing"}.`,
                    }),
                  );
            },
          );
        });
      const play = (entry: Played): Stream.Stream<SDKMessage, AgentSdkFailed> => {
        if ("in" in entry) {
          return Stream.fromEffectDrain(take(entry.in));
        }
        if ("call" in entry) {
          // The time until the call is the caller's; what follows it is timed from it.
          played = Math.max(played, entry.t);
          // The interrupt is the only call so far.
          return Stream.fromEffectDrain(Queue.take(calls));
        }
        if ("answered" in entry) {
          // The time until the answer is the caller's; what follows it is timed from it.
          played = Math.max(played, entry.t);
          return Stream.fromEffectDrain(answered(entry.answered));
        }
        const wait = Duration.millis(Math.max(0, entry.t - played));
        played = Math.max(played, entry.t);
        if ("ask" in entry) {
          return Stream.fromEffectDrain(Effect.andThen(Effect.sleep(wait), ask(entry)));
        }
        return Stream.fromEffect(Effect.as(Effect.sleep(wait), withReplaced(entry.out, replaced)));
      };
      return {
        messages: Stream.fromIterable(entries).pipe(Stream.flatMap(play)),
        interrupt: Effect.andThen(giveUpAsks, Queue.offer(calls, "interrupt")).pipe(Effect.asVoid),
      } satisfies AgentQuery;
    }),
  };
};

/**
 * An Agent SDK that passes everything through to another and writes it down as entries of
 * a recording, each at its time on Effect's clock.
 */
export const recordingThrough = (sdk: AgentSdk, entries: Array<Entry>): AgentSdk => ({
  query: Effect.fnUntraced(function* (params: QueryParams) {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    const since = () => clock.currentTimeMillisUnsafe() - started;
    entries.push({ query: startOf(params.options) });
    async function* prompt() {
      for await (const message of params.prompt) {
        entries.push({ t: since(), in: message });
        yield message;
      }
    }
    const canUseTool = params.options.canUseTool;
    const options =
      canUseTool === undefined
        ? params.options
        : {
            ...params.options,
            // The ask is written where Claude Code asked, its answer filled in once given,
            // and where it was given follows as a line of its own.
            canUseTool: (async (tool, input, asked) => {
              const t = since();
              const { toolUseID } = asked;
              const ask: Ask = { tool, input, toolUseID, ...shownOf(asked) };
              const place = entries.push({ t, ask, answer: null }) - 1;
              const answer = await canUseTool(tool, input, asked);
              entries[place] = { t, ask, answer };
              entries.push({ t: since(), answered: toolUseID });
              return answer;
            }) satisfies CanUseTool,
          };
    const running = yield* sdk.query({ ...params, prompt: prompt(), options });
    return {
      messages: running.messages.pipe(
        Stream.tap((message) =>
          Effect.sync(() => {
            entries.push({ t: since(), out: message });
          }),
        ),
      ),
      interrupt: Effect.andThen(
        Effect.sync(() => {
          entries.push({ t: since(), call: "interrupt" });
        }),
        running.interrupt,
      ),
    } satisfies AgentQuery;
  }),
});

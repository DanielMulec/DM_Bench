/**
 * Recordings of the real Claude Code: what the Harness Adapter handed to the Agent SDK and
 * what the Agent SDK delivered, with the time of each line. Played back where the Agent SDK
 * would deliver its messages, a recording lets the real Harness Adapter run without a
 * sign-in; the time between its lines passes on Effect's clock, so that a test moves it.
 *
 * A recording is a JSON Lines file in `recordings/`: `{"about": …}` first, then for each
 * query, one Turn, `{"query": …}` with the conversation it resumed, one `{"t": …, "in": …}`
 * for each message handed in, one `{"t": …, "out": …}` for each message delivered, one
 * `{"t": …, "ask": …, "answer": …}` for each time Claude Code asked whether a tool may run
 * and the Harness Adapter answered, and one `{"t": …, "call": …}` for each call the Harness
 * Adapter made to Claude Code while it ran, such as `"interrupt"`, `t` in milliseconds since
 * the query started. A recording of one query may leave out its `{"query": …}` line.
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

import { AgentSdkFailed } from "./agent-sdk.ts";
import type { AgentQuery, AgentSdk, QueryParams } from "./agent-sdk.ts";

/** The folder that holds the recordings. */
export const recordingsFolder = join(import.meta.dirname, "../recordings");

/** The conversation a query resumed, and where, as the Harness Adapter handed them in. */
const QueryStart = Schema.Struct({
  resume: Schema.NullOr(Schema.String),
  resumeSessionAt: Schema.NullOr(Schema.String),
});
export type QueryStart = typeof QueryStart.Type;

/** A call the Harness Adapter makes to Claude Code while a query runs. */
const Call = Schema.Literals(["interrupt"]);
export type Call = typeof Call.Type;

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
    }),
    answer: Schema.Unknown,
  }),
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

/** What Claude Code asked when it asked whether a tool may run. */
export interface Ask {
  readonly tool: string;
  /** The input of the tool call, as Claude Code gives it. */
  readonly input: Parameters<CanUseTool>[1];
  readonly toolUseID: string;
  readonly agentID?: string;
}

/**
 * One line of a recording: the start of a query, or, at its time, a message handed in, a
 * message delivered, what Claude Code asked about a tool with the answer it was given, or a
 * call the Harness Adapter made to Claude Code.
 */
export type Entry =
  | { readonly query: QueryStart }
  | { readonly t: number; readonly in: SDKUserMessage }
  | { readonly t: number; readonly out: SDKMessage }
  | { readonly t: number; readonly ask: Ask; readonly answer: PermissionResult | null }
  | { readonly t: number; readonly call: Call };

const entryOf = (line: Line): ReadonlyArray<Entry> => {
  if ("query" in line) {
    return [{ query: line.query }];
  }
  if ("call" in line) {
    return [{ t: line.t, call: line.call }];
  }
  if ("in" in line && isUserMessage(line.in)) {
    return [{ t: line.t, in: line.in }];
  }
  if ("out" in line && isMessage(line.out)) {
    return [{ t: line.t, out: line.out }];
  }
  if ("ask" in line && isAnswer(line.answer)) {
    const { agentID, ...ask } = line.ask;
    return [
      { t: line.t, ask: agentID === undefined ? ask : { ...ask, agentID }, answer: line.answer },
    ];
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

const newConversation: QueryStart = { resume: null, resumeSessionAt: null };

// The queries of a recording, each with the lines that follow its start.
const queriesOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<RecordedQuery> =>
  entries.reduce<Array<{ start: QueryStart; entries: Array<Played> }>>((queries, entry) => {
    if ("query" in entry) {
      queries.push({ start: entry.query, entries: [] });
    } else if (queries.length === 0) {
      queries.push({ start: newConversation, entries: [entry] });
    } else {
      queries.at(-1)?.entries.push(entry);
    }
    return queries;
  }, []);

const startOf = (options: {
  readonly resume?: string | undefined;
  readonly resumeSessionAt?: string | undefined;
}): QueryStart => ({
  resume: options.resume ?? null,
  resumeSessionAt: options.resumeSessionAt ?? null,
});

/**
 * An Agent SDK that plays the recording with that name: a query plays the recorded query
 * that resumed the same conversation at the same place, and fails when the recording has no
 * such query. It reads each message handed in where the recording took one and fails when
 * that message is not the recorded one, asks the Harness Adapter about a tool where Claude
 * Code asked and fails when the answer is not the recorded one, waits for each call the
 * Harness Adapter made where the recording holds it and fails when the call is another, and
 * delivers the recorded messages at their times. A call the recording does not hold changes
 * nothing in what it delivers.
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
      // Asks the Harness Adapter what Claude Code asked it where the recording did.
      const ask = (recorded: { readonly ask: Ask; readonly answer: PermissionResult | null }) => {
        const { canUseTool } = options;
        if (canUseTool === undefined) {
          return Effect.fail(
            new AgentSdkFailed({
              message: `The recording asked about ${recorded.ask.tool} and the Harness Adapter gave no way to answer.`,
            }),
          );
        }
        return Effect.flatMap(
          Effect.promise((signal) =>
            canUseTool(recorded.ask.tool, recorded.ask.input, {
              signal,
              toolUseID: recorded.ask.toolUseID,
              requestId: recorded.ask.toolUseID,
              ...(recorded.ask.agentID === undefined ? null : { agentID: recorded.ask.agentID }),
            }),
          ),
          (answer): Effect.Effect<void, AgentSdkFailed> =>
            answer?.behavior === recorded.answer?.behavior
              ? Effect.sync(() => replace(answerText(recorded.answer), answerText(answer)))
              : Effect.fail(
                  new AgentSdkFailed({
                    message: `The recording was answered ${recorded.answer?.behavior ?? "nothing"} on ${recorded.ask.tool} and is answered ${answer?.behavior ?? "nothing"}.`,
                  }),
                ),
        );
      };
      // Waits for the Harness Adapter's next call where the recording holds one.
      const called = (recorded: Call) =>
        Effect.flatMap(Queue.take(calls), (call): Effect.Effect<void, AgentSdkFailed> =>
          call === recorded
            ? Effect.void
            : Effect.fail(
                new AgentSdkFailed({
                  message: `The recording was called ${recorded} and is called ${call}.`,
                }),
              ),
        );
      const play = (entry: Played): Stream.Stream<SDKMessage, AgentSdkFailed> => {
        if ("in" in entry) {
          return Stream.fromEffectDrain(take(entry.in));
        }
        if ("call" in entry) {
          // The time until the call is the caller's; what follows it is timed from it.
          played = Math.max(played, entry.t);
          return Stream.fromEffectDrain(called(entry.call));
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
        interrupt: Queue.offer(calls, "interrupt").pipe(Effect.asVoid),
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
            canUseTool: (async (tool, input, asked) => {
              const t = since();
              const answer = await canUseTool(tool, input, asked);
              const { agentID, toolUseID } = asked;
              entries.push({
                t,
                ask: {
                  tool,
                  input,
                  toolUseID,
                  ...(agentID === undefined ? null : { agentID }),
                },
                answer,
              });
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

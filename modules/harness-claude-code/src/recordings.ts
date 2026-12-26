/**
 * Recordings of the real Claude Code: what the Harness Adapter handed to the Agent SDK and
 * what the Agent SDK delivered, with the time of each line. Played back where the Agent SDK
 * would deliver its messages, a recording lets the real Harness Adapter run without a
 * sign-in; the time between its lines passes on Effect's clock, so that a test moves it.
 *
 * A recording is a JSON Lines file in `recordings/`: `{"about": …}` first, then for each
 * query, one Turn, `{"query": …}` with the conversation it resumed, one `{"t": …, "in": …}`
 * for each message handed in and one `{"t": …, "out": …}` for each message delivered, `t` in
 * milliseconds since the query started. A recording of one query may leave out its
 * `{"query": …}` line. `recordings/README.md` says how a recording is made.
 */
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Clock, Duration, Effect, Schema, Stream } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AgentSdkFailed } from "./agent-sdk.ts";
import type { AgentSdk } from "./agent-sdk.ts";

/** The folder that holds the recordings. */
export const recordingsFolder = join(import.meta.dirname, "../recordings");

/** The conversation a query resumed, and where, as the Harness Adapter handed them in. */
const QueryStart = Schema.Struct({
  resume: Schema.NullOr(Schema.String),
  resumeSessionAt: Schema.NullOr(Schema.String),
});
export type QueryStart = typeof QueryStart.Type;

const Line = Schema.Union([
  Schema.Struct({ about: Schema.Unknown }),
  Schema.Struct({ query: QueryStart }),
  Schema.Struct({ t: Schema.Finite, in: Schema.Unknown }),
  Schema.Struct({ t: Schema.Finite, out: Schema.Unknown }),
]);
type Line = typeof Line.Type;

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Line));

const isMessage = (value: unknown): value is SDKMessage =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const isUserMessage = (value: unknown): value is SDKUserMessage =>
  isMessage(value) && value.type === "user";

/**
 * One line of a recording: the start of a query, or a message handed in or delivered, at its
 * time.
 */
export type Entry =
  | { readonly query: QueryStart }
  | { readonly t: number; readonly in: SDKUserMessage }
  | { readonly t: number; readonly out: SDKMessage };

const entryOf = (line: Line): ReadonlyArray<Entry> => {
  if ("query" in line) {
    return [{ query: line.query }];
  }
  if ("in" in line && isUserMessage(line.in)) {
    return [{ t: line.t, in: line.in }];
  }
  if ("out" in line && isMessage(line.out)) {
    return [{ t: line.t, out: line.out }];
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

// A message as delivered, with the recorded ids of the messages handed in replaced by the
// ids of the messages handed in now.
const withIds = (message: SDKMessage, ids: ReadonlyMap<string, string>): SDKMessage => {
  let text = JSON.stringify(message);
  for (const [recorded, now] of ids) {
    text = text.replaceAll(recorded, now);
  }
  const parsed: unknown = JSON.parse(text);
  return isMessage(parsed) ? parsed : message;
};

type Played =
  | { readonly t: number; readonly in: SDKUserMessage }
  | { readonly t: number; readonly out: SDKMessage };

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
 * such query. It reads each message handed in where the recording took one, fails when that
 * message is not the recorded one, and delivers the recorded messages at their times.
 */
export const replayRecording = (name: string): AgentSdk => {
  const queries = queriesOf(readRecording(name));
  return {
    query: ({ options, prompt }) =>
      Stream.suspend(() => {
        const start = startOf(options);
        const entries = queries.find(
          (recorded) => JSON.stringify(recorded.start) === JSON.stringify(start),
        )?.entries;
        if (entries === undefined) {
          return Stream.fail(
            new AgentSdkFailed({
              message: `The recording ${name} has no query that resumes ${JSON.stringify(start)}.`,
            }),
          );
        }
        const handedIn = prompt[Symbol.asyncIterator]();
        const ids = new Map<string, string>();
        const mapId = (recorded: string | undefined, now: string | undefined) => {
          if (recorded !== undefined && now !== undefined) {
            ids.set(recorded, now);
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
                JSON.stringify(message?.message.content) !==
                JSON.stringify(recorded.message.content)
              ) {
                return Effect.fail(
                  new AgentSdkFailed({
                    message: `The recording took ${JSON.stringify(recorded.message.content)} and was handed ${JSON.stringify(message?.message.content)}.`,
                  }),
                );
              }
              return Effect.sync(() => mapId(recorded.uuid, message?.uuid));
            },
          );
        const play = (entry: Played): Stream.Stream<SDKMessage, AgentSdkFailed> => {
          if ("in" in entry) {
            return Stream.fromEffect(take(entry.in)).pipe(Stream.drain);
          }
          const wait = Duration.millis(Math.max(0, entry.t - played));
          played = Math.max(played, entry.t);
          return Stream.fromEffect(Effect.as(Effect.sleep(wait), withIds(entry.out, ids)));
        };
        return Stream.fromIterable(entries).pipe(Stream.flatMap(play));
      }),
  };
};

/**
 * An Agent SDK that passes everything through to another and writes it down as entries of
 * a recording, each at its time on Effect's clock.
 */
export const recordingThrough = (sdk: AgentSdk, entries: Array<Entry>): AgentSdk => ({
  query: (params) =>
    Stream.unwrap(
      Effect.gen(function* () {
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
        return sdk.query({ ...params, prompt: prompt() }).pipe(
          Stream.tap((message) =>
            Effect.sync(() => {
              entries.push({ t: since(), out: message });
            }),
          ),
        );
      }),
    ),
});

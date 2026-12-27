/**
 * Recordings of the real Claude Code: what the Harness Adapter handed to the Agent SDK and
 * what the Agent SDK delivered, with the time of each line. Played back where the Agent SDK
 * would deliver its messages, a recording lets the real Harness Adapter run without a
 * sign-in; the time between its lines passes on Effect's clock, so that a test moves it.
 *
 * A recording is a JSON Lines file in `recordings/`: `{"about": …}` first, then
 * `{"t": …, "startUp": …}` with Claude Code's start-up answer when it was asked for one without
 * a message, then for each query, one Turn, `{"query": …}` with the conversation it resumed,
 * the mode Claude Code was started in, the Model and effort level it was handed and the title
 * it gave a new conversation, one
 * `{"t": …, "startUp": …}` with the query's own start-up answer, one `{"t": …, "in": …}` for
 * each message handed in, one `{"t": …, "out": …}` for each message delivered, one
 * `{"t": …, "ask": …, "answer": …}` for each time Claude Code asked whether a tool may run,
 * with the Harness Adapter's answer, and `{"t": …, "answered": …}` where that answer was
 * given, and one `{"t": …, "call": …}` for each call the Harness Adapter made to Claude Code
 * while it ran, `"interrupt"` or `{"setPermissionMode": …}`, `t` in milliseconds since the
 * query started. An ask
 * without its `answered` line was answered at once, or never when its answer is null. Beside
 * the queries, for each title call, `{"titleCall": …}` with what the Harness Adapter asked,
 * and one `{"t": …, "titleOut": …}` for each message Claude Code delivered to it, `t` in
 * milliseconds since the call started; its lines can come among a query's. Between the
 * queries, `{"named": …}` for each name the Harness Adapter wrote into a conversation.
 * `recordings/README.md` says how a recording is made.
 */
import type {
  CanUseTool,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Clock, Deferred, Duration, Effect, Option, Queue, Schema, Stream } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SessionSettings } from "@dm-bench/core/shapes";

import { AgentSdkFailed, StartUpAnswer } from "./agent-sdk.ts";
import type { AgentQuery, AgentSdk, OnceParams, QueryParams } from "./agent-sdk.ts";
import { claudeCodeMode, modeOptions, permissionModes, settableModes } from "./modes.ts";
import type { SettableMode } from "./modes.ts";
import { picksOf } from "./options.ts";

/** The folder that holds the recordings. */
export const recordingsFolder = join(import.meta.dirname, "../recordings");

/**
 * The conversation a query resumed, and where, the mode Claude Code was started in, with
 * whether bypassing its permissions was permitted, the Model and effort level it was handed,
 * and the title it gave a new conversation, each of the last three only when it was handed
 * one, as the Harness Adapter handed them in.
 */
const QueryStart = Schema.Struct({
  resume: Schema.NullOr(Schema.String),
  resumeSessionAt: Schema.NullOr(Schema.String),
  permissionMode: Schema.NullOr(Schema.String),
  allowDangerouslySkipPermissions: Schema.Boolean,
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});
type QueryStart = typeof QueryStart.Type;

/** A name the Harness Adapter wrote into a conversation: Claude Code's id of it, and the name. */
const Named = Schema.Struct({
  conversation: Schema.String.check(
    Schema.makeFilter(
      (id: string) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id) ||
        "Claude Code names a conversation by a UUID",
    ),
  ),
  name: Schema.String,
});
type Named = typeof Named.Type;

/**
 * A call the Harness Adapter makes to Claude Code while a query runs: the interrupt of the
 * user's stop, or setting the mode Claude Code goes on in.
 */
const Call = Schema.Union([
  Schema.Literal("interrupt"),
  Schema.Struct({ setPermissionMode: Schema.Literals(settableModes) }),
]);
type Call = typeof Call.Type;

/**
 * What the Harness Adapter asked a title call: the prompt, the system prompt, the Model, the
 * tools it gave Claude Code and whether Claude Code was to save the conversation, each as it
 * handed them in; null where it handed none or a preset.
 */
const TitleCall = Schema.Struct({
  prompt: Schema.String,
  systemPrompt: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  tools: Schema.NullOr(Schema.Array(Schema.String)),
  persistSession: Schema.Boolean,
});
type TitleCall = typeof TitleCall.Type;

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
  Schema.Struct({ t: Schema.Finite, startUp: StartUpAnswer }),
  Schema.Struct({ titleCall: TitleCall }),
  Schema.Struct({ t: Schema.Finite, titleOut: Schema.Unknown }),
  Schema.Struct({ named: Named }),
]);
type Line = typeof Line.Type;

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Line));

const isMessage = (value: unknown): value is SDKMessage =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const isUserMessage = (value: unknown): value is SDKUserMessage =>
  isMessage(value) && value.type === "user";

const isAnswerTexts = Schema.is(Schema.Record(Schema.String, Schema.String));

// The answers to a question that an allow carries back, which are texts under each question's
// text, or none.
const carriesAnswers = (value: object): boolean => {
  const input = "updatedInput" in value ? value.updatedInput : undefined;
  return (
    typeof input !== "object" ||
    input === null ||
    !("answers" in input) ||
    isAnswerTexts(input.answers)
  );
};

// What the Harness Adapter answered: a permission result, or null for no answer.
const isAnswer = (value: unknown): value is PermissionResult | null =>
  value === null ||
  (typeof value === "object" &&
    "behavior" in value &&
    (value.behavior === "allow" || value.behavior === "deny") &&
    carriesAnswers(value));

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
 * One line of a recording: the start of a query, or, at its time, Claude Code's start-up
 * answer, a message handed in, a message delivered, what Claude Code asked about a tool with
 * the answer it was given, where that answer was given, by the id of the tool call, or a call
 * the Harness Adapter made to Claude Code. A start-up answer before the first query is the one
 * Claude Code gave without a message, timed from when it was asked. Apart from these, the
 * start of a title call, a message delivered to the title call started last, and a name
 * written into a conversation.
 */
export type Entry =
  | { readonly query: QueryStart }
  | { readonly titleCall: TitleCall }
  | { readonly named: Named }
  | { readonly t: number; readonly titleOut: SDKMessage }
  | { readonly t: number; readonly startUp: StartUpAnswer }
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
  if ("titleCall" in line) {
    return [{ titleCall: line.titleCall }];
  }
  if ("named" in line) {
    return [{ named: line.named }];
  }
  if ("titleOut" in line && isMessage(line.titleOut)) {
    return [{ t: line.t, titleOut: line.titleOut }];
  }
  if ("call" in line) {
    return [{ t: line.t, call: line.call }];
  }
  if ("answered" in line) {
    return [{ t: line.t, answered: line.answered }];
  }
  if ("startUp" in line) {
    return [{ t: line.t, startUp: line.startUp }];
  }
  if ("in" in line && isUserMessage(line.in)) {
    return [{ t: line.t, in: line.in }];
  }
  if ("out" in line && isMessage(line.out)) {
    return [{ t: line.t, out: line.out }];
  }
  if ("ask" in line) {
    if (!isAnswer(line.answer)) {
      throw new Error(
        `A recording's ask holds no answer of the Harness Adapter's: ${JSON.stringify(line)}`,
      );
    }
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

// The answers to a question that an allow carries back to Claude Code, as JSON; null if none.
const answersIn = (answer: PermissionResult | null): string =>
  JSON.stringify((answer?.behavior === "allow" ? answer.updatedInput?.["answers"] : null) ?? null);

// Why the Harness Adapter's answer is not the recorded one, or undefined when it is: the same
// behaviour, and for a question the same answers, which Claude Code's later messages repeat.
const unlikeRecorded = (
  tool: string,
  recorded: PermissionResult | null,
  given: PermissionResult | null,
): string | undefined => {
  if (given?.behavior !== recorded?.behavior) {
    return `The recording was answered ${recorded?.behavior ?? "nothing"} on ${tool} and is answered ${given?.behavior ?? "nothing"}.`;
  }
  const [then, now] = [answersIn(recorded), answersIn(given)];
  return then === now
    ? undefined
    : `The recording was given the answers ${then} on ${tool} and is given ${now}.`;
};

const callText = (call: Call): string => JSON.stringify(call);

type TitleEntry = Extract<
  Entry,
  { readonly titleCall: TitleCall } | { readonly titleOut: unknown }
>;

// The lines beside the queries: a title call's, and a name written into a conversation.
type Aside = TitleEntry | Extract<Entry, { readonly named: Named }>;

type Played = Exclude<Entry, { readonly query: QueryStart } | Aside>;

type StartUpEntry = Extract<Entry, { readonly startUp: StartUpAnswer }>;

interface RecordedQuery {
  readonly start: QueryStart;
  readonly entries: ReadonlyArray<Played>;
}

interface RecordedTitleCall {
  readonly asked: TitleCall;
  /** The messages Claude Code delivered, each at its time since the call started. */
  readonly messages: ReadonlyArray<{ readonly t: number; readonly titleOut: SDKMessage }>;
}

interface Recorded {
  /** The start-up answer Claude Code gave without a message, if the recording holds one. */
  readonly asked: StartUpEntry | undefined;
  readonly queries: ReadonlyArray<RecordedQuery>;
  readonly titleCalls: ReadonlyArray<RecordedTitleCall>;
}

const isTitleEntry = (entry: Entry): entry is TitleEntry =>
  "titleCall" in entry || "titleOut" in entry;

// Whether the line stands beside the queries, so that no query plays it.
const isAside = (entry: Entry): entry is Aside => isTitleEntry(entry) || "named" in entry;

// The title calls of a recording, each with the messages delivered to it, which follow its
// start among the other lines. A message before the first start belongs to no call, and the
// recording is refused whole.
const titleCallsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<RecordedTitleCall> =>
  entries.filter(isTitleEntry).reduce<
    Array<{
      asked: TitleCall;
      messages: Array<{ readonly t: number; readonly titleOut: SDKMessage }>;
    }>
  >((found, entry) => {
    if ("titleCall" in entry) {
      found.push({ asked: entry.titleCall, messages: [] });
      return found;
    }
    const last = found.at(-1);
    if (last === undefined) {
      throw new Error(
        `A recording's title message comes before its first title call: ${JSON.stringify(entry)}`,
      );
    }
    last.messages.push(entry);
    return found;
  }, []);

// The start-up answer Claude Code gave without a message, which comes first if the recording
// holds one, and the queries of a recording, each with the lines that follow its start. Any
// other line before the first start belongs to no query, and the recording is refused whole.
const recordedOf = (all: ReadonlyArray<Entry>): Recorded => {
  const entries = all.filter((entry) => !isAside(entry));
  const [first, ...rest] = entries;
  const asked = first !== undefined && "startUp" in first ? first : undefined;
  const queries = (asked === undefined ? entries : rest).reduce<
    Array<{ start: QueryStart; entries: Array<Played> }>
  >((found, entry) => {
    if ("query" in entry) {
      found.push({ start: entry.query, entries: [] });
      return found;
    }
    const last = found.at(-1);
    if (last === undefined || isAside(entry)) {
      throw new Error(
        `A recording's line comes before its first query line: ${JSON.stringify(entry)}`,
      );
    }
    last.entries.push(entry);
    return found;
  }, []);
  return { asked, queries, titleCalls: titleCallsOf(all) };
};

/** What the Harness Adapter asks of a title call, as a recording holds it. */
const titleCallOf = ({ options, prompt }: OnceParams): TitleCall => ({
  prompt,
  systemPrompt: typeof options.systemPrompt === "string" ? options.systemPrompt : null,
  model: options.model ?? null,
  tools: Array.isArray(options.tools) ? options.tools : null,
  persistSession: options.persistSession ?? true,
});

/**
 * The title call that plays a call that asks `asked`: of the recorded calls that asked the
 * same, the one in the same place as this call among them, and the last once they are used
 * up; or why there is none.
 */
const titleCallFor = (
  name: string,
  calls: ReadonlyArray<RecordedTitleCall>,
  asked: TitleCall,
  place: number,
): Effect.Effect<RecordedTitleCall, AgentSdkFailed> => {
  const same = calls.filter((call) => JSON.stringify(call.asked) === JSON.stringify(asked));
  const call = same[Math.min(place, same.length - 1)];
  return call === undefined
    ? Effect.fail(
        new AgentSdkFailed({
          message: `The recording ${name} holds no title call that asks the same.`,
        }),
      )
    : Effect.succeed(call);
};

// The messages of a recorded title call, each at its time since the call started.
const playedTitleCall = ({ messages }: RecordedTitleCall): Stream.Stream<SDKMessage> => {
  let played = 0;
  return Stream.fromIterable(messages).pipe(
    Stream.mapEffect(({ t, titleOut }) => {
      const wait = Duration.millis(Math.max(0, t - played));
      played = Math.max(played, t);
      return Effect.as(Effect.sleep(wait), titleOut);
    }),
  );
};

const startOf = (options: {
  readonly resume?: string | undefined;
  readonly resumeSessionAt?: string | undefined;
  readonly permissionMode?: string | undefined;
  readonly allowDangerouslySkipPermissions?: boolean | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | number | undefined;
}): QueryStart => ({
  resume: options.resume ?? null,
  resumeSessionAt: options.resumeSessionAt ?? null,
  permissionMode: options.permissionMode ?? null,
  allowDangerouslySkipPermissions: options.allowDangerouslySkipPermissions ?? false,
  ...(options.model === undefined ? null : { model: options.model }),
  ...(options.effort === undefined ? null : { effort: String(options.effort) }),
});

// What a query is played by: its start without the title it gave a new conversation, which
// the playback notes and does not match on.
const playedBy = ({ title: _title, ...start }: QueryStart): string => JSON.stringify(start);

// Claude Code's id of the conversation a recorded query ran on, as its first message names it.
const conversationOf = (entries: ReadonlyArray<Played>): string | null =>
  entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out.session_id]
      : [],
  )[0] ?? null;

/**
 * A name the Harness Adapter gave one of Claude Code's conversations, as a playback notes it:
 * Claude Code's id of the conversation, as the recording names it, or null when the recorded
 * query names none; the name; and whether a new conversation was started with it or it was
 * written into one later.
 */
interface NameNoted {
  readonly conversation: string | null;
  readonly name: string;
  readonly how: "startedWith" | "written";
}

/** An Agent SDK that plays a recording, and the names it noted, in their order. */
export interface Playback extends AgentSdk {
  /** The names noted so far. */
  readonly names: ReadonlyArray<NameNoted>;
  /** The names noted, once at least `count` of them are. */
  readonly namesUpTo: (count: number) => Effect.Effect<ReadonlyArray<NameNoted>>;
}

/**
 * What a Session is set to for the recording's first query to play: the settings under which
 * the Harness Adapter starts Claude Code in the mode the recording was made in, handing it the
 * Model and effort level the recording was handed, and sets it to the mode the recording's
 * first query was set to, as on an approved plan. Under Plan, every Permission Mode but Full
 * access starts Claude Code alike; where no call tells them apart, the first of them is given.
 */
export const recordedSettings = (name: string): SessionSettings => {
  const [first] = recordedOf(readRecording(name)).queries;
  const setTo = first?.entries.flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" ? [entry.call.setPermissionMode] : [],
  )[0];
  const fits = (settings: SessionSettings) => {
    const started = startOf(modeOptions(settings));
    return (
      started.permissionMode === first?.start.permissionMode &&
      started.allowDangerouslySkipPermissions === first.start.allowDangerouslySkipPermissions &&
      (setTo === undefined || claudeCodeMode(settings.permissionMode) === setTo)
    );
  };
  const picks = picksOf({ model: first?.start.model, effort: first?.start.effort });
  const found = [false, true]
    .flatMap((plan) =>
      permissionModes.map((permissionMode) => new SessionSettings({ permissionMode, plan, picks })),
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
 * and delivers the recorded messages at their times. A recorded answer to a question is the
 * same only with the same answers, and a recorded call only with the same call. As Claude Code
 * does, an interrupt and the query's end give up every ask still waiting for its answer. An
 * interrupt where the recording holds none still to come ends what it delivers at once, as a
 * Claude Code that stops and gives no result, as when DM Bench's stop interrupts a Turn that
 * was recorded without a stop; beside that, a call the recording does not hold changes nothing
 * in what it delivers, but fails the next call it holds.
 * A query gives its start-up answer where the recording holds one, and none when it holds
 * none. Asked for a start-up answer without a message, it gives the one the recording holds,
 * at its time, and fails when it holds none. A title call plays a recorded title call that
 * asked the same, each message at its time, and fails when the recording holds none, as a
 * Claude Code that gives no title.
 * It notes, in `names`, the title a query that starts a new conversation gives it, which a
 * query that resumes one does not take, as Claude Code keeps the resumed one's own; and each
 * name written into a conversation the recording holds, in a folder a query of this playback
 * ran it in, or in any folder when none did, as after a restart. Writing one into any other
 * fails in Claude Code's words, as for a conversation it does not keep. A test reads the names
 * from here and never from Claude Code's files.
 */
export const replayRecording = (name: string): Playback => {
  const { asked, queries, titleCalls } = recordedOf(readRecording(name));
  // How many title calls asked the same so far, by what they asked.
  const titleCallsMade = new Map<string, number>();
  const names: Array<NameNoted> = [];
  // Those who wait for a number of names, each told once the names reach it.
  const waiting = new Set<() => void>();
  // Notes a name and wakes those who wait, each of whom goes on once enough names are noted.
  const note = (noted: NameNoted) => {
    names.push(noted);
    for (const wake of waiting) {
      wake();
    }
  };
  // The names once at least `count` are noted: at once when they are, else at the note that
  // makes them so. A wait that is interrupted is no longer woken.
  const namesUpTo = (count: number) =>
    Effect.callback<ReadonlyArray<NameNoted>>((resume) => {
      const wake = () => {
        if (names.length >= count) {
          waiting.delete(wake);
          resume(Effect.succeed([...names]));
        }
      };
      waiting.add(wake);
      wake();
      return Effect.sync(() => waiting.delete(wake));
    });
  // The conversations the recording holds, and for each the folders the queries played so far
  // ran it in. Claude Code keeps a conversation in the folder of its project, also once the
  // Host that started it has stopped: one that no query of this playback ran, as after a
  // restart, takes a name in any folder.
  const held = new Set(queries.flatMap(({ entries }) => conversationOf(entries) ?? []));
  const foldersRun = new Map<string, Set<string | undefined>>();
  return {
    names,
    namesUpTo,
    renameSession: ({ dir, sessionId, title }) =>
      Effect.suspend(() => {
        const folders = foldersRun.get(sessionId);
        if (!held.has(sessionId) || (folders !== undefined && !folders.has(dir))) {
          return Effect.fail(
            new AgentSdkFailed({
              message: `Session ${sessionId} not found in project directory for ${dir}`,
            }),
          );
        }
        note({ conversation: sessionId, name: title, how: "written" });
        return Effect.void;
      }),
    queryOnce: (params: OnceParams) =>
      Effect.suspend(() => {
        const titleCall = titleCallOf(params);
        const key = JSON.stringify(titleCall);
        const place = titleCallsMade.get(key) ?? 0;
        titleCallsMade.set(key, place + 1);
        return Effect.map(titleCallFor(name, titleCalls, titleCall, place), playedTitleCall);
      }),
    startUp:
      asked === undefined
        ? Effect.fail(
            new AgentSdkFailed({ message: `The recording ${name} holds no start-up answer.` }),
          )
        : Effect.as(Effect.sleep(Duration.millis(asked.t)), asked.startUp),
    query: Effect.fnUntraced(function* ({ options, prompt }: QueryParams) {
      const start = startOf(options);
      const entries = queries.find(
        (recorded) => playedBy(recorded.start) === playedBy(start),
      )?.entries;
      if (entries === undefined) {
        return yield* new AgentSdkFailed({
          message: `The recording ${name} has no query that resumes ${JSON.stringify(start)}.`,
        });
      }
      const conversation = conversationOf(entries);
      if (conversation !== null) {
        foldersRun.set(conversation, (foldersRun.get(conversation) ?? new Set()).add(options.cwd));
      }
      if (options.resume === undefined && options.title !== undefined) {
        note({ conversation, name: options.title, how: "startedWith" });
      }
      const calls = yield* Queue.unbounded<Call>();
      // The calls the Harness Adapter made, as it made them, and how many the recording took.
      const made: Array<Call> = [];
      let callsPlayed = 0;
      // The place of the entry the playback is at, and whether an interrupt the recording holds
      // no more of ended what it delivers.
      let at = 0;
      const stopped = yield* Deferred.make<void>();
      const interruptAhead = () =>
        entries.slice(at).some((entry) => "call" in entry && entry.call === "interrupt");
      const call = (madeNow: Call) =>
        Effect.andThen(
          Effect.sync(() => made.push(madeNow)),
          Queue.offer(calls, madeNow),
        ).pipe(Effect.asVoid);
      let startedUp = Option.none<StartUpAnswer>();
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
              const unlike = unlikeRecorded(recorded.ask.tool, recorded.answer, answer);
              return unlike === undefined
                ? Effect.sync(() => replace(answerText(recorded.answer), answerText(answer)))
                : Effect.fail(new AgentSdkFailed({ message: unlike }));
            },
          );
        });
      // Takes the Harness Adapter's call where the recording took it, and fails when it is
      // another call, or when the call sets the mode before an answer and an answer comes
      // without it.
      const takeCall = (recorded: Call, place: number) => {
        const taken = Effect.flatMap(Queue.take(calls), (call) =>
          callText(call) === callText(recorded)
            ? Effect.void
            : Effect.fail(
                new AgentSdkFailed({
                  message: `The recording took the call ${callText(recorded)} and was made ${callText(call)}.`,
                }),
              ),
        );
        const answeredWithout = Effect.promise(() =>
          Promise.race([...asking.values()].map((waiting) => waiting.answer)),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              made.length > place
                ? Effect.never
                : Effect.fail(
                    new AgentSdkFailed({
                      message: `The recording took the call ${callText(recorded)} before the answer, and the answer came without it.`,
                    }),
                  ),
            ),
          ),
        );
        return recorded === "interrupt" ? taken : Effect.raceFirst(taken, answeredWithout);
      };
      const play = (entry: Played): Stream.Stream<SDKMessage, AgentSdkFailed> => {
        if ("in" in entry) {
          return Stream.fromEffectDrain(take(entry.in));
        }
        if ("call" in entry) {
          // The time until the call is the caller's; what follows it is timed from it.
          played = Math.max(played, entry.t);
          const place = callsPlayed;
          callsPlayed += 1;
          return Stream.fromEffectDrain(takeCall(entry.call, place));
        }
        if ("answered" in entry) {
          // The time until the answer is the caller's; what follows it is timed from it.
          played = Math.max(played, entry.t);
          return Stream.fromEffectDrain(answered(entry.answered));
        }
        const wait = Duration.millis(Math.max(0, entry.t - played));
        played = Math.max(played, entry.t);
        if ("startUp" in entry) {
          return Stream.fromEffectDrain(
            Effect.andThen(
              Effect.sleep(wait),
              Effect.sync(() => {
                startedUp = Option.some(entry.startUp);
              }),
            ),
          );
        }
        if ("ask" in entry) {
          return Stream.fromEffectDrain(Effect.andThen(Effect.sleep(wait), ask(entry)));
        }
        return Stream.fromEffect(Effect.as(Effect.sleep(wait), withReplaced(entry.out, replaced)));
      };
      return {
        startUpAnswer: Effect.sync(() => startedUp),
        messages: Stream.fromIterable([...entries.entries()]).pipe(
          Stream.flatMap(([place, entry]) => {
            at = place;
            return play(entry);
          }),
          Stream.interruptWhen(Deferred.await(stopped)),
        ),
        interrupt: Effect.andThen(
          giveUpAsks,
          Effect.suspend(() =>
            interruptAhead() ? call("interrupt") : Deferred.succeed(stopped, undefined),
          ),
        ).pipe(Effect.asVoid),
        setPermissionMode: (mode: SettableMode) => call({ setPermissionMode: mode }),
      } satisfies AgentQuery;
    }),
  };
};

/**
 * An Agent SDK that passes everything through to another and writes it down as entries of
 * a recording, each at its time on Effect's clock.
 */
export const recordingThrough = (sdk: AgentSdk, entries: Array<Entry>): AgentSdk => ({
  // Written once the name was written, so that a write that failed is not taken for one.
  renameSession: (params) =>
    Effect.tap(sdk.renameSession(params), () =>
      Effect.sync(() => {
        entries.push({ named: { conversation: params.sessionId, name: params.title } });
      }),
    ),
  queryOnce: Effect.fnUntraced(function* (params: OnceParams) {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    entries.push({ titleCall: titleCallOf(params) });
    const messages = yield* sdk.queryOnce(params);
    return messages.pipe(
      Stream.tap((message) =>
        Effect.sync(() => {
          entries.push({ t: clock.currentTimeMillisUnsafe() - started, titleOut: message });
        }),
      ),
    );
  }),
  startUp: Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    const answer = yield* sdk.startUp;
    entries.push({ t: clock.currentTimeMillisUnsafe() - started, startUp: answer });
    return answer;
  }),
  query: Effect.fnUntraced(function* (params: QueryParams) {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    const since = () => clock.currentTimeMillisUnsafe() - started;
    const { title } = params.options;
    entries.push({
      query: { ...startOf(params.options), ...(title === undefined ? null : { title }) },
    });
    let startUpWritten = false;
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
      // Written where the Harness Adapter first finds it, before the message that follows it.
      startUpAnswer: Effect.tap(running.startUpAnswer, (answer) =>
        Effect.sync(() => {
          if (Option.isSome(answer) && !startUpWritten) {
            startUpWritten = true;
            entries.push({ t: since(), startUp: answer.value });
          }
        }),
      ),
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
      setPermissionMode: (mode: SettableMode) =>
        Effect.andThen(
          Effect.sync(() => {
            entries.push({ t: since(), call: { setPermissionMode: mode } });
          }),
          running.setPermissionMode(mode),
        ),
    } satisfies AgentQuery;
  }),
});

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Duration, Effect, Option, Stream } from "effect";

import { SessionSettings } from "@dm-bench/core/shapes";
import { randomUUID } from "node:crypto";

import { AgentSdkFailed } from "../agent-sdk.ts";
import type { OnceParams, StartUpAnswer } from "../agent-sdk.ts";
import { claudeCodeMode, modeOptions, permissionModes } from "../modes.ts";
import { modelClaudeCodePicksItself, picksOf } from "../options.ts";
import { titlePromptOf } from "../title-call.ts";
import { decodeTitleAnnounced } from "../translation/renaming.ts";
import { isMessage, readRecording } from "./format.ts";
import type { Call, Entry, Named, QueryStart, TitleCall } from "./format.ts";

type TitleEntry = Extract<
  Entry,
  { readonly titleCall: TitleCall } | { readonly titleOut: unknown }
>;

/**
 * The lines beside the queries: a title call's, and a name written into a conversation or handed
 * the query that runs it.
 */
type Aside = TitleEntry | Extract<Entry, { readonly named: Named } | { readonly renamed: Named }>;

/** A line a query plays. */
export type Played = Exclude<Entry, { readonly query: QueryStart } | Aside>;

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

const isAside = (entry: Entry): entry is Aside =>
  isTitleEntry(entry) || "named" in entry || "renamed" in entry;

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

/** The recording's start-up answer, queries and title calls, each query with its own lines. */
export const recordedOf = (all: ReadonlyArray<Entry>): Recorded => {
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
export const titleCallOf = ({ options, prompt }: OnceParams): TitleCall => ({
  prompt,
  systemPrompt: typeof options.systemPrompt === "string" ? options.systemPrompt : null,
  model: options.model ?? null,
  tools: Array.isArray(options.tools) ? options.tools : null,
  persistSession: options.persistSession ?? true,
  framed: true,
});

/**
 * The recorded title call that plays a call that asks `asked`, as `recordings/README.md` says,
 * or why there is none.
 */
export const titleCallFor = (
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

/** How far a playback has come in a recording's time, which never goes back. */
export interface RecordedTime {
  /** Moves to `t` without waiting, as at a line the Harness Adapter's own step played. */
  readonly moveTo: (t: number) => void;
  /** How long to wait for `t` from where the playback has come; moves to `t`. */
  readonly waitFor: (t: number) => Duration.Duration;
}

export const recordedTime = (): RecordedTime => {
  let played = 0;
  const moveTo = (t: number) => {
    played = Math.max(played, t);
  };
  return {
    moveTo,
    waitFor: (t) => {
      const wait = Duration.millis(Math.max(0, t - played));
      moveTo(t);
      return wait;
    },
  };
};

/** The messages of a recorded title call, each at its time since the call started. */
export const playedTitleCall = ({ messages }: RecordedTitleCall): Stream.Stream<SDKMessage> => {
  const time = recordedTime();
  return Stream.fromIterable(messages).pipe(
    Stream.mapEffect(({ t, titleOut }) => Effect.as(Effect.sleep(time.waitFor(t)), titleOut)),
  );
};

const normalizeRecordedStart = (start: QueryStart): QueryStart => ({
  ...start,
  resumeSessionAt: null,
  model: start.model ?? modelClaudeCodePicksItself,
});

const normalizeRecordedTitleCall = (call: RecordedTitleCall): RecordedTitleCall =>
  call.asked.framed === true
    ? call
    : { ...call, asked: { ...call.asked, prompt: titlePromptOf(call.asked.prompt), framed: true } };

/**
 * The recording's start-up answer, queries and title calls as a playback matches them: a start
 * with no `model` on `"default"`, and one with a `resumeSessionAt` without it, as every recorded
 * place is its conversation's end; and a title call not `framed` asked its `prompt` framed.
 */
export const recordedForPlayback = (all: ReadonlyArray<Entry>): Recorded => {
  const recorded = recordedOf(all);
  return {
    asked: recorded.asked,
    queries: recorded.queries.map((query) => ({
      ...query,
      start: normalizeRecordedStart(query.start),
    })),
    titleCalls: recorded.titleCalls.map(normalizeRecordedTitleCall),
  };
};

/** How a query started, as a recording holds it, from the options it was handed. */
export const startOf = (options: {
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

/**
 * What a Session is set to for the recording's first query to play as it was made, also the mode
 * a recording started in plan mode was set to on an approved plan. Under Plan, where no call tells
 * the Permission Modes apart, the first of them is given.
 */
export const recordedSettings = (name: string): SessionSettings => {
  const [first] = recordedOf(readRecording(name)).queries;
  const setTo = (first?.start.permissionMode === "plan" ? first.entries : []).flatMap((entry) =>
    "call" in entry && typeof entry.call === "object" && "setPermissionMode" in entry.call
      ? [entry.call.setPermissionMode]
      : [],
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
 * The titles Claude Code announced in a query's lines, in their order, which it keeps in the
 * conversation's file (`slash-rename.jsonl`).
 */
export const titlesAnnounced = (entries: ReadonlyArray<Played>): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    "out" in entry
      ? Option.match(decodeTitleAnnounced(entry.out), {
          onNone: () => [],
          onSome: ({ title }) => [title],
        })
      : [],
  );

/**
 * Whether Claude Code's running query in the conversation `current` takes a name handed to it, or
 * refuses it in its words, as the probe of #91 saw them; once taken, the announcement of the name
 * that Claude Code then delivers.
 */
export const renameTaken = (
  title: string,
  conversationId: string,
  current: string | null,
): Effect.Effect<ReadonlyArray<SDKMessage>, AgentSdkFailed> => {
  if (conversationId !== current) {
    return Effect.fail(new AgentSdkFailed({ message: "session_id is not the current session" }));
  }
  if (title.length === 0) {
    return Effect.fail(new AgentSdkFailed({ message: "title must be non-empty" }));
  }
  const announced: unknown = {
    type: "system",
    subtype: "session_title_changed",
    title,
    uuid: randomUUID(),
    session_id: conversationId,
  };
  return Effect.succeed(isMessage(announced) ? [announced] : []);
};

/** Claude Code's id of the conversation a query's lines begin, or null where they begin none. */
export const conversationOf = (entries: ReadonlyArray<Played>): string | null =>
  entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out.session_id]
      : [],
  )[0] ?? null;

/** The place of the recorded query that resumes the conversation of the one at `at`, or -1. */
export const queryResumingAfter = (
  queries: ReadonlyArray<{ readonly start: QueryStart; readonly entries: ReadonlyArray<Played> }>,
  at: number,
): number => {
  const after = conversationOf(queries[at]?.entries ?? []);
  return queries.findIndex(
    ({ start: { resume } }, other) => other > at && resume !== null && resume === after,
  );
};

/** The calls recorded in `segments` of a query, in their order. */
export const callsOf = (segments: ReadonlyArray<ReadonlyArray<Played>>): ReadonlyArray<Call> =>
  segments.flatMap((segment) => segment.flatMap((entry) => ("call" in entry ? [entry.call] : [])));

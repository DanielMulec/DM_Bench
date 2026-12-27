import type {
  CanUseTool,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { StartUpAnswer } from "../agent-sdk.ts";
import { settableModes } from "../modes.ts";

/** The folder that holds the recordings. */
export const recordingsFolder = join(import.meta.dirname, "../../recordings");

const QueryStart = Schema.Struct({
  resume: Schema.NullOr(Schema.String),
  resumeSessionAt: Schema.NullOr(Schema.String),
  permissionMode: Schema.NullOr(Schema.String),
  allowDangerouslySkipPermissions: Schema.Boolean,
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});
/**
 * The conversation a query resumed, and where, the mode Claude Code was started in, with
 * whether bypassing its permissions was permitted, the Model and effort level it was handed,
 * and the title it gave a new conversation, each of the last three only when it was handed
 * one, as the Harness Adapter handed them in.
 */
export type QueryStart = typeof QueryStart.Type;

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
/** A name the Harness Adapter wrote into a conversation: Claude Code's id of it, and the name. */
export type Named = typeof Named.Type;

const Call = Schema.Union([
  Schema.Literal("interrupt"),
  Schema.Struct({ setPermissionMode: Schema.Literals(settableModes) }),
]);
/**
 * A call the Harness Adapter makes to Claude Code while a query runs: the interrupt of the
 * user's stop, or setting the mode Claude Code goes on in.
 */
export type Call = typeof Call.Type;

const TitleCall = Schema.Struct({
  prompt: Schema.String,
  systemPrompt: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  tools: Schema.NullOr(Schema.Array(Schema.String)),
  persistSession: Schema.Boolean,
});
/**
 * What the Harness Adapter asked a title call: the prompt, the system prompt, the Model, the
 * tools it gave Claude Code and whether Claude Code was to save the conversation, each as it
 * handed them in; null where it handed none or a preset.
 */
export type TitleCall = typeof TitleCall.Type;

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

/** Whether a value is a message of the Agent SDK's, by the `type` every message has. */
export const isMessage = (value: unknown): value is SDKMessage =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

const isUserMessage = (value: unknown): value is SDKUserMessage =>
  isMessage(value) && value.type === "user";

const isAnswerTexts = Schema.is(Schema.Record(Schema.String, Schema.String));

const carriesNoAnswersOrTexts = (value: object): boolean => {
  const input = "updatedInput" in value ? value.updatedInput : undefined;
  return (
    typeof input !== "object" ||
    input === null ||
    !("answers" in input) ||
    isAnswerTexts(input.answers)
  );
};

const isAnswer = (value: unknown): value is PermissionResult | null =>
  value === null ||
  (typeof value === "object" &&
    "behavior" in value &&
    (value.behavior === "allow" || value.behavior === "deny") &&
    carriesNoAnswersOrTexts(value));

/**
 * What Claude Code asked when it asked whether a tool may run, with what a request shows of
 * it: Claude Code's own sentence, its reason and the path that made it ask, when it gave them.
 */
export interface Ask {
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

/** What an ask shows beside its tool call, without the fields Claude Code did not give. */
export const shownOf = ({ agentID, blockedPath, decisionReason, title }: AskShown) => ({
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

/**
 * The entries of the recording with that name. `recordings/README.md` says the form of a
 * recording and how one is made.
 */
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

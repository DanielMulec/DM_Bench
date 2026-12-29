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
import { effortLevels } from "../options.ts";
import { ClaudeConversationId } from "../uuid.ts";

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
/** The start of a recorded query, as the Harness Adapter handed it in. */
export type QueryStart = typeof QueryStart.Type;

const Named = Schema.Struct({
  conversation: ClaudeConversationId,
  name: Schema.String,
});
/** A name the Harness Adapter wrote into a conversation, or handed the query that runs it. */
export type Named = typeof Named.Type;

const SettingCall = Schema.Union([
  Schema.Struct({ setPermissionMode: Schema.Literals(settableModes) }),
  Schema.Struct({ setModel: Schema.String }),
  Schema.Struct({
    applyFlagSettings: Schema.Struct({ effortLevel: Schema.Literals(effortLevels) }),
  }),
]);
/** A call that sets what Claude Code's running query goes on with. */
export type SettingCall = typeof SettingCall.Type;

const Call = Schema.Union([
  Schema.Literal("interrupt"),
  Schema.Struct({ stopTask: Schema.String }),
  SettingCall,
]);
/** A call the Harness Adapter makes to Claude Code while a query runs. */
export type Call = typeof Call.Type;

const TitleCall = Schema.Struct({
  prompt: Schema.String,
  systemPrompt: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  tools: Schema.NullOr(Schema.Array(Schema.String)),
  persistSession: Schema.Boolean,
});
/**
 * What the Harness Adapter asked a title call, as it handed it in; null where it handed none
 * or a preset.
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
  Schema.Struct({ t: Schema.Finite, renamed: Named }),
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
 * it.
 */
export interface Ask {
  readonly tool: string;
  readonly input: Parameters<CanUseTool>[1];
  readonly toolUseID: string;
  readonly agentID?: string;
  readonly title?: string;
  readonly decisionReason?: string;
  readonly blockedPath?: string;
}

/** One line of a recording, as `recordings/README.md` gives its form. */
export type Entry =
  | { readonly query: QueryStart }
  | { readonly titleCall: TitleCall }
  | { readonly named: Named }
  | { readonly t: number; readonly renamed: Named }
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
  if ("query" in line || "titleCall" in line || "named" in line || "renamed" in line) {
    return [line];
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

const handedIn = (name: string): ReadonlyArray<SDKUserMessage["message"]["content"]> =>
  readRecording(name).flatMap((entry) => ("in" in entry ? [entry.in.message.content] : []));

/**
 * The text of each message the recording with that name was handed, in their order: of a
 * message with images, its text block, empty for one of images alone.
 */
export const recordedMessages = (name: string): ReadonlyArray<string> =>
  handedIn(name).map((content) =>
    typeof content === "string"
      ? content
      : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
  );

export interface RecordedImage {
  readonly type: string;
  readonly base64: string;
}

/** The images of each message the recording with that name was handed, in their order. */
export const recordedImages = (name: string): ReadonlyArray<ReadonlyArray<RecordedImage>> =>
  handedIn(name).map((content) =>
    typeof content === "string"
      ? []
      : content.flatMap((block) =>
          block.type === "image" && block.source.type === "base64"
            ? [{ type: block.source.media_type, base64: block.source.data }]
            : [],
        ),
  );

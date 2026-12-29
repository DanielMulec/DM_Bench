// Whether a running Claude Code's conversation went on outside DM Bench, read in the end of its file
// as T3 Code reads it (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1514-1552`, `:16109-16160`).
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import { Effect, Option, Schema } from "effect";
import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { ClaudeCodeFolders } from "./project-trust.ts";
import { ClaudeConversationId } from "./uuid.ts";

/** How much of the file's end is read first, then wider, each only when the read before held no known id. */
export const tailReads = [16 * 1024, 2 * 1024 * 1024, 32 * 1024 * 1024] as const;

/**
 * What the conversation's file holds after the last message the process reported: nothing from
 * outside, or messages from outside, and the place a new process resumes at so that it has them,
 * null for the conversation's end.
 */
export type Outside =
  | { readonly _tag: "Nothing" }
  | {
      readonly _tag: "WentOn";
      readonly conversationId: string;
      readonly resumeAt: string | null;
    };

const nothing: Outside = { _tag: "Nothing" };

const lineMarks = {
  isSidechain: Schema.optionalKey(Schema.Unknown),
  isMeta: Schema.optionalKey(Schema.Unknown),
  isCompactSummary: Schema.optionalKey(Schema.Unknown),
};

const ConversationLine = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("user"),
    uuid: Schema.String,
    message: Schema.Struct({
      content: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]),
    }),
    ...lineMarks,
  }),
  Schema.Struct({
    type: Schema.Literal("assistant"),
    uuid: Schema.String,
    message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
    ...lineMarks,
  }),
]);
type ConversationLine = typeof ConversationLine.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(ConversationLine));

// Claude Code's own words for a user's interrupt, and for a tool call it then refused, which a
// resume leaves behind (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1458-1497`).
const interruptedForToolUse = "[Request interrupted by user for tool use]";

const InterruptNote = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.Literals(["[Request interrupted by user]", interruptedForToolUse]),
});
const isInterruptNote = Schema.is(InterruptNote);

const RefusedToolUse = Schema.Struct({
  type: Schema.Literal("tool_result"),
  is_error: Schema.Literal(true),
  content: Schema.String.check(
    Schema.makeFilter((content: string) =>
      content.startsWith("The user doesn't want to proceed with this tool use."),
    ),
  ),
});
const isRefusedToolUse = Schema.is(RefusedToolUse);

const beforeTrailingInterrupts = (messages: ReadonlyArray<ConversationLine>): number => {
  let end = messages.length;
  let toolInterrupted = false;
  for (let message = messages[end - 1]; message?.type === "user"; message = messages[end - 1]) {
    const { content } = message.message;
    const blocks: ReadonlyArray<unknown> =
      typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (blocks.length === 0) {
      break;
    }
    if (blocks.every(isInterruptNote)) {
      toolInterrupted ||= blocks.some(
        (block) => isInterruptNote(block) && block.text === interruptedForToolUse,
      );
    } else if (!toolInterrupted || !blocks.every(isRefusedToolUse)) {
      break;
    }
    end -= 1;
  }
  return end;
};

/** What lines of a conversation's file hold after the last one a process reported. */
type AfterTheReported =
  | { readonly wentOn: false }
  | { readonly wentOn: true; readonly resumeAt: string | null };

// Lines with no reported id before them prove nothing, as they can all be older than the process
// (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1521-1524`).
const afterTheReported = (
  lines: ReadonlyArray<string>,
  reported: ReadonlySet<string>,
): AfterTheReported | undefined => {
  let anchored = false;
  let unseen: Array<ConversationLine> = [];
  for (const text of lines) {
    const line = Option.getOrUndefined(decodeLine(text));
    if (line === undefined) {
      continue;
    }
    if (reported.has(line.uuid)) {
      anchored = true;
      unseen = [];
    } else if (
      line.isSidechain !== true &&
      line.isMeta !== true &&
      line.isCompactSummary !== true
    ) {
      unseen.push(line);
    }
  }
  if (!anchored) {
    return undefined;
  }
  const end = beforeTrailingInterrupts(unseen);
  if (end === 0) {
    return { wentOn: false };
  }
  return { wentOn: true, resumeAt: end === unseen.length ? null : (unseen[end - 1]?.uuid ?? null) };
};

const linesOfTheEnd = async (file: string, maxBytes: number) => {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    // A short first read can miss a later reported message, and a cut read starts mid-line (#96,
    // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16125-16137`).
    if (start > 0 && maxBytes === tailReads[0] && bytesRead !== maxBytes) {
      return { lines: [], wholeFile: false };
    }
    const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
    lines.pop();
    if (start > 0) {
      lines.shift();
    }
    return { lines, wholeFile: start === 0 };
  } finally {
    await handle.close();
  }
};

const readOutside = Effect.fnUntraced(function* (file: string, reported: ReadonlySet<string>) {
  for (const maxBytes of tailReads) {
    const read = yield* Effect.tryPromise(() => linesOfTheEnd(file, maxBytes));
    const after = afterTheReported(read.lines, reported);
    if (after !== undefined) {
      return after;
    }
    if (read.wholeFile) {
      break;
    }
  }
  return undefined;
});

const newestFileOf = (projects: string, conversationId: string) =>
  Effect.promise(async () => {
    const entries = await readdir(projects, { withFileTypes: true }).catch(() => []);
    let newest: { readonly file: string; readonly changed: number } | undefined;
    for (const entry of entries) {
      if (entry.isFile()) {
        continue;
      }
      const file = join(projects, entry.name, `${conversationId}.jsonl`);
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile() === true && (newest === undefined || info.mtimeMs > newest.changed)) {
        newest = { file, changed: info.mtimeMs };
      }
    }
    return newest?.file;
  });

const decodeInit = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.Literal("init"),
    session_id: ClaudeConversationId,
  }),
);

/**
 * What one Claude Code process reported of its Harness Conversation, and the conversation's file,
 * found once for each conversation the process runs.
 */
export class ConversationFile {
  readonly #projects: () => string;
  readonly #reported = new Set<string>();
  #conversation: string | null = null;
  #file: string | undefined;

  /** Finds the file under `CLAUDE_CONFIG_DIR` as `folders` names it, or the home folder's `.claude`. */
  constructor(folders: ClaudeCodeFolders, workingFolder: string) {
    this.#projects = () => {
      const configDir = folders.configDir();
      return join(
        configDir === undefined || configDir === ""
          ? join(folders.home(), ".claude")
          : resolve(workingFolder, configDir),
        "projects",
      );
    };
  }

  /** Claude Code's id of the conversation, as the process named it last at a start; null before. */
  get conversationId(): string | null {
    return this.#conversation;
  }

  /** Notes a message Claude Code delivered: the conversation it names at a start, a message of the main agent. */
  seen(message: SDKMessage): void {
    const init = decodeInit(message);
    if (Option.isSome(init) && init.value.session_id !== this.#conversation) {
      this.#conversation = init.value.session_id;
      this.#file = undefined;
    }
    if (
      (message.type === "user" || message.type === "assistant") &&
      message.parent_tool_use_id === null &&
      message.uuid !== undefined
    ) {
      this.#reported.add(message.uuid);
    }
  }

  /**
   * Whether the conversation's file holds messages after the last one the process reported that it
   * did not report. A process that reported none, a file that is missing or cannot be read, and an
   * end of the file that holds no reported id are nothing from outside.
   */
  readonly wentOnOutside: Effect.Effect<Outside> = Effect.suspend(() => {
    const conversationId = this.#conversation;
    const reported = this.#reported;
    if (conversationId === null || reported.size === 0) {
      return Effect.succeed(nothing);
    }
    const found =
      this.#file === undefined
        ? Effect.tap(newestFileOf(this.#projects(), conversationId), (file) =>
            Effect.sync(() => {
              if (conversationId === this.#conversation) {
                this.#file = file;
              }
            }),
          )
        : Effect.succeed(this.#file);
    return found.pipe(
      Effect.flatMap((file) =>
        file === undefined ? Effect.undefined : readOutside(file, reported),
      ),
      Effect.map((after): Outside =>
        after?.wentOn === true
          ? { _tag: "WentOn", conversationId, resumeAt: after.resumeAt }
          : nothing,
      ),
      Effect.orElseSucceed(() => nothing),
    );
  });
}

/**
 * The places where the next process of a conversation resumes, for each conversation whose last
 * process was replaced because it went on outside; once each.
 */
export class PlacesAfterOutside {
  readonly #places = new Map<string, string | null>();

  /** Notes where the next process of the conversation resumes. */
  note(outside: Extract<Outside, { readonly _tag: "WentOn" }>): void {
    this.#places.set(outside.conversationId, outside.resumeAt);
  }

  /** Forgets the place of a conversation whose process took the next Turn after all. */
  forget(conversationId: string | null): void {
    if (conversationId !== null) {
      this.#places.delete(conversationId);
    }
  }

  /** `start` as it resumes at the place noted for its conversation, which is then forgotten. */
  take(start: TurnStart): TurnStart {
    const { resume } = start;
    if (resume === null || !this.#places.has(resume.conversationId)) {
      return start;
    }
    const resumeAt = this.#places.get(resume.conversationId) ?? null;
    this.#places.delete(resume.conversationId);
    return { ...start, resume: { ...resume, resumeAt } };
  }
}

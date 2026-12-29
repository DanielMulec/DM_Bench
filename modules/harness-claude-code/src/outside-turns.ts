// Whether a running Claude Code's conversation went on outside DM Bench, read in the end of its file
// as T3 Code reads it (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1514-1552`, `:16109-16160`).
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import { Duration, Effect, Option, Schema } from "effect";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { configFolderOf } from "./project-trust.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";

/** How much of the file's end is read first, then wider, each only when the read before held no known id. */
export const tailReads = [16 * 1024, 2 * 1024 * 1024, 32 * 1024 * 1024] as const;

/**
 * How long a look at the file is given, well inside the Core's limit on the answer of `takesTurn`;
 * after it, the file counts as holding nothing from outside.
 */
export const readLimit = Duration.seconds(2);

/** What the conversation's file holds after the last message the process reported. */
export type Outside =
  | { readonly _tag: "Nothing" }
  | {
      readonly _tag: "WentOn";
      readonly conversationId: string;
      /** Where a new process resumes so that it has the messages from outside; null for the conversation's end. */
      readonly resumeAt: string | null;
    };

/** Messages from outside, after the last message the process reported. */
export type WentOn = Extract<Outside, { readonly _tag: "WentOn" }>;

const nothing: Outside = { _tag: "Nothing" };

const lineFlags = {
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
    ...lineFlags,
  }),
  Schema.Struct({
    type: Schema.Literal("assistant"),
    uuid: Schema.String,
    message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
    ...lineFlags,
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

/** The lines of a conversation's file after the last one a process reported. */
type Unseen =
  | { readonly wentOn: false }
  | {
      readonly wentOn: true;
      /** The place a new process resumes at so that it has them; null for the conversation's end. */
      readonly resumeAt: string | null;
    };

// Lines with no reported id before them prove nothing, and a summary of a compaction is no message
// from outside but is in the history T3 Code places a resume in (#96,
// `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1521-1555`, `:1836-1864`).
const unseenAfterTheReported = (
  lines: ReadonlyArray<string>,
  reported: ReadonlySet<string>,
): Unseen | undefined => {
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
    } else if (line.isSidechain !== true && line.isMeta !== true) {
      unseen.push(line);
    }
  }
  if (!anchored) {
    return undefined;
  }
  const messages = unseen.filter((line) => line.isCompactSummary !== true);
  if (beforeTrailingInterrupts(messages) === 0) {
    return { wentOn: false };
  }
  const end = beforeTrailingInterrupts(unseen);
  return { wentOn: true, resumeAt: end === unseen.length ? null : (unseen[end - 1]?.uuid ?? null) };
};

const linesOfTheEnd = async (file: string, maxBytes: number) => {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.length - filled,
        start + filled,
      );
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    // A short first read can miss a later reported message, and a cut read starts mid-line (#96,
    // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16125-16137`).
    if (start > 0 && maxBytes === tailReads[0] && filled !== maxBytes) {
      return { lines: [], wholeFile: false };
    }
    const lines = buffer.subarray(0, filled).toString("utf8").split("\n");
    lines.pop();
    if (start > 0) {
      lines.shift();
    }
    return { lines, wholeFile: start === 0 };
  } finally {
    await handle.close();
  }
};

const readUnseen = Effect.fnUntraced(function* (file: string, reported: ReadonlySet<string>) {
  for (const maxBytes of tailReads) {
    const read = yield* Effect.tryPromise(() => linesOfTheEnd(file, maxBytes));
    const unseen = unseenAfterTheReported(read.lines, reported);
    if (unseen !== undefined) {
      return unseen;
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

/**
 * What one Claude Code process reported of its Harness Conversation, and the conversation's file,
 * found once for each conversation the process runs, once it is found.
 */
export class ReportedConversation {
  readonly #projects: () => string;
  readonly #reported = new Set<string>();
  #conversation: string | null = null;
  #file: string | undefined;

  /** Finds the file under `CLAUDE_CONFIG_DIR` as `folders` names it, or the home folder's `.claude`. */
  constructor(folders: ClaudeCodeFolders, workingFolder: string) {
    // T3 Code trims `CLAUDE_CONFIG_DIR` before it looks for the file (#96,
    // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16033-16040`).
    this.#projects = () =>
      join(
        configFolderOf(folders.configDir()?.trim(), workingFolder) ??
          join(folders.home(), ".claude"),
        "projects",
      );
  }

  /** Claude Code's id of the conversation, as the process named it last at a start; null before. */
  get conversationId(): string | null {
    return this.#conversation;
  }

  /** How many messages of the main agent the process reported. */
  get reportedCount(): number {
    return this.#reported.size;
  }

  /** Notes the conversation Claude Code named at a start, null where it named none that is read. */
  startedOn(conversationId: string | null): void {
    if (conversationId !== null && conversationId !== this.#conversation) {
      this.#conversation = conversationId;
      this.#file = undefined;
    }
  }

  /** Notes a message Claude Code delivered, where it is one of the main agent's. */
  seen(message: SDKMessage): void {
    if (
      (message.type === "user" || message.type === "assistant") &&
      message.parent_tool_use_id === null &&
      message.uuid !== undefined
    ) {
      this.#reported.add(message.uuid);
    }
  }

  /**
   * Whether the file holds messages after the last one the process reported, counting those reported
   * during the look; no report, no readable file, no reported id in its end, a look longer than
   * `readLimit`, and another conversation begun meanwhile are nothing from outside.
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
        file === undefined ? Effect.undefined : readUnseen(file, reported),
      ),
      Effect.map((unseen): Outside =>
        unseen?.wentOn === true && conversationId === this.#conversation
          ? { _tag: "WentOn", conversationId, resumeAt: unseen.resumeAt }
          : nothing,
      ),
      Effect.orElseSucceed(() => nothing),
      Effect.timeoutOption(readLimit),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.as(
              Effect.logWarning(
                "Claude Code's conversation file was not read within the limit; it counts as holding nothing from outside.",
                { conversation: conversationId },
              ),
              nothing,
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
  });
}

/**
 * The conversations whose last process was ended for messages from outside, each with that
 * process's report: the next process of each reads anew where it resumes, once.
 */
export class ResumesAfterOutside {
  readonly #noted = new Map<
    string,
    { readonly conversation: ReportedConversation; readonly reportedCount: number }
  >();

  note(outside: WentOn, conversation: ReportedConversation): void {
    this.#noted.set(outside.conversationId, {
      conversation,
      reportedCount: conversation.reportedCount,
    });
  }

  /** Forgets what was noted from `conversation`, whose process takes the Turn or found nothing from outside. */
  forget(conversation: ReportedConversation): void {
    for (const [conversationId, noted] of this.#noted) {
      if (noted.conversation === conversation) {
        this.#noted.delete(conversationId);
      }
    }
  }

  /**
   * `start` resuming where the file of its conversation, read again now, places it, else at its end;
   * unchanged where nothing was noted, or the noted process reported a message or began another since.
   */
  startOf(start: TurnStart): Effect.Effect<TurnStart> {
    return Effect.suspend(() => {
      const { resume } = start;
      const noted = resume === null ? undefined : this.#noted.get(resume.conversationId);
      if (resume === null || noted === undefined) {
        return Effect.succeed(start);
      }
      this.#noted.delete(resume.conversationId);
      const { conversation, reportedCount } = noted;
      if (
        conversation.conversationId !== resume.conversationId ||
        conversation.reportedCount !== reportedCount
      ) {
        return Effect.succeed(start);
      }
      return Effect.map(conversation.wentOnOutside, (outside): TurnStart => ({
        ...start,
        resume: { ...resume, resumeAt: outside._tag === "WentOn" ? outside.resumeAt : null },
      }));
    });
  }
}

// Whether a running Claude Code's conversation went on outside DM Bench, read in the end of its file
// as T3 Code reads it (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1514-1552`, `:16109-16160`).
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import { Effect, Option } from "effect";
import { join } from "node:path";

import {
  beforeTrailingInterrupts,
  decodeLine,
  newestFileOf,
  resumePlaceOf,
  tailReads,
  withinTheReadLimit,
} from "./conversation-file.ts";
import type { ConversationLine, TailReader } from "./conversation-file.ts";
import { configFolderOf } from "./project-trust.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";

/**
 * What the end of the conversation's file tells of messages after the last one the process
 * reported: some from outside, none, or nothing that can be told.
 */
export type Outside =
  | {
      readonly _tag: "WentOn";
      readonly conversationId: string;
      /** The file the messages from outside are in. */
      readonly file: string;
    }
  | { readonly _tag: "UpToDate" }
  | { readonly _tag: "Inconclusive" };

/** Messages from outside, after the last message the process reported. */
export type WentOn = Extract<Outside, { readonly _tag: "WentOn" }>;

const upToDate: Outside = { _tag: "UpToDate" };
const inconclusive: Outside = { _tag: "Inconclusive" };

// Lines with no reported id before them prove nothing, as they can all be older than the process
// (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1521-1555`).
const verdictOf = (
  lines: ReadonlyArray<string>,
  reported: ReadonlySet<string>,
): "wentOn" | "upToDate" | undefined => {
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
  return beforeTrailingInterrupts(unseen) > 0 ? "wentOn" : "upToDate";
};

const readVerdict = Effect.fnUntraced(function* (
  file: string,
  reported: ReadonlySet<string>,
  readTail: TailReader,
) {
  for (const maxBytes of tailReads) {
    const read = yield* Effect.tryPromise(() => readTail(file, maxBytes));
    const verdict = verdictOf(read.lines, reported);
    if (verdict !== undefined) {
      return verdict;
    }
    if (read.wholeFile) {
      break;
    }
  }
  return undefined;
});

/**
 * What one Claude Code process reported of its Harness Conversation, and the conversation's file,
 * found once when found for each conversation the process runs.
 */
export class ReportedConversation {
  readonly #projects: () => string;
  readonly #readTail: TailReader;
  readonly #reported = new Set<string>();
  #conversation: string | null = null;
  #file: string | undefined;

  /** Finds the file under `CLAUDE_CONFIG_DIR` as `folders` names it, or the home folder's `.claude`. */
  constructor(folders: ClaudeCodeFolders, workingFolder: string, readTail: TailReader) {
    // T3 Code trims `CLAUDE_CONFIG_DIR` before it looks for the file (#96,
    // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16033-16040`).
    this.#projects = () =>
      join(
        configFolderOf(folders.configDir()?.trim(), workingFolder) ??
          join(folders.home(), ".claude"),
        "projects",
      );
    this.#readTail = readTail;
  }

  /** Notes the conversation Claude Code named at a start; null, none read, keeps the one before. */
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
   * `readLimit`, and another conversation begun meanwhile are inconclusive.
   */
  readonly wentOnOutside: Effect.Effect<Outside> = Effect.suspend(() => {
    const conversationId = this.#conversation;
    const reported = this.#reported;
    if (conversationId === null || reported.size === 0) {
      return Effect.succeed(inconclusive);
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
    const verdict = Effect.flatMap(found, (file) =>
      file === undefined
        ? Effect.succeed(inconclusive)
        : Effect.map(readVerdict(file, reported, this.#readTail), (read): Outside => {
            if (read === undefined || conversationId !== this.#conversation) {
              return inconclusive;
            }
            return read === "wentOn" ? { _tag: "WentOn", conversationId, file } : upToDate;
          }),
    );
    return withinTheReadLimit(
      Effect.orElseSucceed(verdict, () => inconclusive),
      inconclusive,
      "Claude Code's conversation file was not read within the limit; whether it went on outside DM Bench is not known.",
      conversationId,
    );
  });
}

/**
 * Where the adapter finds and reads conversations' files, and the conversations whose last process
 * was ended for messages from outside: the next process of each reads its place anew, once.
 */
export class OutsideTurns {
  readonly #folders: ClaudeCodeFolders;
  readonly #readTail: TailReader;
  readonly #noted = new Map<
    string,
    { readonly conversation: ReportedConversation; readonly file: string }
  >();

  constructor(folders: ClaudeCodeFolders, readTail: TailReader) {
    this.#folders = folders;
    this.#readTail = readTail;
  }

  /** What a new process in `workingFolder` reports of its conversation. */
  reportedIn(workingFolder: string): ReportedConversation {
    return new ReportedConversation(this.#folders, workingFolder, this.#readTail);
  }

  note(outside: WentOn, conversation: ReportedConversation): void {
    this.#noted.set(outside.conversationId, { conversation, file: outside.file });
  }

  /** Forgets what was noted from `conversation`, whose process takes the Turn or found no message from outside. */
  forget(conversation: ReportedConversation): void {
    for (const [conversationId, noted] of this.#noted) {
      if (noted.conversation === conversation) {
        this.#noted.delete(conversationId);
      }
    }
  }

  /**
   * `start` resuming where the file of its noted conversation, read now, places it, else at its
   * end; as it is where nothing was noted. The note is taken once the read ends.
   */
  startOf(start: TurnStart): Effect.Effect<TurnStart> {
    return Effect.suspend(() => {
      const { resume } = start;
      const noted = resume === null ? undefined : this.#noted.get(resume.conversationId);
      if (resume === null || noted === undefined) {
        return Effect.succeed(start);
      }
      return Effect.map(
        resumePlaceOf(noted.file, this.#readTail, resume.conversationId),
        (resumeAt): TurnStart => {
          if (this.#noted.get(resume.conversationId) === noted) {
            this.#noted.delete(resume.conversationId);
          }
          return { ...start, resume: { ...resume, resumeAt } };
        },
      );
    });
  }
}

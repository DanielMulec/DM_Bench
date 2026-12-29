import { Effect } from "effect";
import type { Schema } from "effect";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ClaudeCodeFolders } from "../project-trust.ts";

/** A line of a conversation's file of Claude Code's, as a test writes it. */
export type Line = Schema.JsonObject;

/** A folder that stands for Claude Code's own, as `CLAUDE_CONFIG_DIR` names it, removed after the test. */
export const throwawayClaudeFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-claude-folder-test-"))),
  (folder) =>
    Effect.sync(() => {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }),
);

/** Claude Code's folders with `claudeFolder` named by `CLAUDE_CONFIG_DIR`. */
export const foldersOf = (claudeFolder: string): ClaudeCodeFolders => ({
  home: () => join(claudeFolder, "no-home"),
  configDir: () => claudeFolder,
});

/** What Claude Code marks a line of its file with, beside its message. */
interface Marks {
  readonly isSidechain?: boolean;
  readonly isMeta?: boolean;
  readonly isCompactSummary?: boolean;
}

export const userLine = (uuid: string, content: Schema.Json, marks: Marks = {}): Line => ({
  type: "user",
  uuid,
  isSidechain: false,
  message: { role: "user", content },
  ...marks,
});

export const answerLine = (uuid: string, text: string, marks: Marks = {}): Line => ({
  type: "assistant",
  uuid,
  isSidechain: false,
  message: { role: "assistant", content: [{ type: "text", text }] },
  ...marks,
});

/** The made-up word a test's conversation was told outside DM Bench. */
export const outsideWord = "quillofrax";

const outsideMessage = "0b5a1f3e-5f0a-4c55-9a43-6c1d0e7a9b21";
export const outsideAnswer = "d4e2c8f1-2b7a-4f3e-8c1d-9e0a5b6c7d82";

/** A user's message and Claude Code's answer from outside DM Bench. */
export const fromOutside: ReadonlyArray<Line> = [
  userLine(outsideMessage, `The made-up word is ${outsideWord}. Reply with the single word ok.`),
  answerLine(outsideAnswer, "ok"),
];

export const interruptNote = userLine(randomUUID(), [
  { type: "text", text: "[Request interrupted by user]" },
]);

/** A line of Claude Code's file that is no message of the conversation, of about `size` bytes. */
export const padding = (size: number): Line => ({
  type: "file-history-snapshot",
  messageId: randomUUID(),
  snapshot: { padding: "x".repeat(size) },
});

/** The kinds of lines after a process's last message that are no message from outside. */
export const noMessagesFromOutside: ReadonlyArray<readonly [string, ReadonlyArray<Line | string>]> =
  [
    [
      "lines of a subagent",
      [
        userLine(randomUUID(), "Look at the folder.", { isSidechain: true }),
        answerLine(randomUUID(), "It holds one file.", { isSidechain: true }),
      ],
    ],
    [
      "lines that are no part of the conversation",
      [
        { type: "custom-title", customTitle: "A name" },
        { type: "summary", summary: "A summary" },
        padding(10),
        { type: "system", subtype: "turn_duration", uuid: randomUUID(), durationMs: 1200 },
        { type: "attachment", uuid: randomUUID(), attachment: { type: "queued_command" } },
        userLine(randomUUID(), "<local-command-caveat>Caveat</local-command-caveat>", {
          isMeta: true,
        }),
        `{"type":"user","uuid":"${randomUUID()}","message":{"role":"user","content":42}}`,
        "not JSON at all",
      ],
    ],
    [
      "a summary of a compaction",
      [userLine(randomUUID(), "This session is being continued…", { isCompactSummary: true })],
    ],
    ["a trailing note of an interrupt alone", [interruptNote]],
  ];

/**
 * Writes the file of the conversation `conversationId` into `project` of Claude Code's folder of
 * projects, a line each, and `halfWritten` after the last line's end.
 */
export const writeConversation = (
  claudeFolder: string,
  conversationId: string,
  lines: ReadonlyArray<Line | string>,
  { halfWritten = "", project = "-Users-someone-code-app" } = {},
): string => {
  const folder = join(claudeFolder, "projects", project);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${conversationId}.jsonl`);
  const text = lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
  writeFileSync(file, `${text.join("\n")}\n${halfWritten}`);
  return file;
};

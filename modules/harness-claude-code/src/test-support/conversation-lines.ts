import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert } from "@effect/vitest";
import { Effect } from "effect";
import type { Schema } from "effect";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readTailFromDisk } from "../conversation-file.ts";
import type { TailReader } from "../conversation-file.ts";
import type { ClaudeCodeFolders } from "../project-trust.ts";
import { readRecording } from "../recordings.ts";
import { recordedOf } from "../replay/recorded.ts";

export type Line = Schema.JsonObject;

export const throwawayClaudeFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-claude-folder-test-"))),
  (folder) =>
    Effect.sync(() => {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }),
);

export const foldersOf = (claudeFolder: string): ClaudeCodeFolders => ({
  home: () => join(claudeFolder, "no-home"),
  configDir: () => claudeFolder,
});

export interface FirstTurn {
  readonly recording: string;
  readonly delivered: ReadonlyArray<SDKMessage>;
  readonly conversationId: string;
  /** The user's first message, as Claude Code sent it back. */
  readonly ownMessage: string;
  /** The main agent's last answer. */
  readonly lastAnswer: string;
}

export const firstTurnOf = (recording: string): FirstTurn => {
  const played =
    recordedOf(readRecording(recording)).queries[0]?.entries.flatMap((entry) =>
      "out" in entry ? [entry.out] : [],
    ) ?? [];
  const delivered = played.slice(0, played.findIndex((message) => message.type === "result") + 1);
  const conversationId = delivered.find(
    (message) => message.type === "system" && message.subtype === "init",
  )?.session_id;
  const ofTheMainAgent = delivered.flatMap((message) =>
    (message.type === "user" || message.type === "assistant") &&
    message.parent_tool_use_id === null &&
    message.uuid !== undefined
      ? [{ type: message.type, uuid: message.uuid }]
      : [],
  );
  const ownMessage = ofTheMainAgent.find((message) => message.type === "user")?.uuid;
  const lastAnswer = ofTheMainAgent.findLast((message) => message.type === "assistant")?.uuid;
  if (conversationId === undefined || ownMessage === undefined || lastAnswer === undefined) {
    return assert.fail(`The first Turn of ${recording} began no conversation or gave no answer.`);
  }
  return { recording, delivered, conversationId, ownMessage, lastAnswer };
};

export const sizeName = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${bytes / 1024} KB` : `${bytes / (1024 * 1024)} MB`;

interface Marks {
  readonly parentUuid?: string | null;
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

export const outsideWord = "quillofrax";

export const outsideAnswerWord = "brindlewump";

const outsideMessage = "0b5a1f3e-5f0a-4c55-9a43-6c1d0e7a9b21";
export const outsideAnswer: UUID = "d4e2c8f1-2b7a-4f3e-8c1d-9e0a5b6c7d82";

export const fromOutside: ReadonlyArray<Line> = [
  userLine(
    outsideMessage,
    `The made-up word is ${outsideWord}. Reply with the single word ${outsideAnswerWord}.`,
  ),
  answerLine(outsideAnswer, outsideAnswerWord),
];

export const interruptNote = userLine(randomUUID(), [
  { type: "text", text: "[Request interrupted by user]" },
]);

export const padding = (size: number): Line => ({
  type: "file-history-snapshot",
  messageId: randomUUID(),
  snapshot: { padding: "x".repeat(size) },
});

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

const linesOf = (lines: ReadonlyArray<Line | string>) =>
  lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join("");

export const writeConversation = (
  claudeFolder: string,
  conversationId: string,
  lines: ReadonlyArray<Line | string>,
  { halfWritten = "", project = "-Users-someone-code-app" } = {},
): string => {
  const folder = join(claudeFolder, "projects", project);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${conversationId}.jsonl`);
  writeFileSync(file, `${linesOf(lines)}${halfWritten}`);
  return file;
};

export const appendConversation = (file: string, lines: ReadonlyArray<Line | string>): void => {
  appendFileSync(file, linesOf(lines));
};

export const pipeInPlaceOf = (file: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      rmSync(file);
      execFileSync("mkfifo", [file], { timeout: 5000 });
    }),
    () =>
      Effect.promise(() =>
        open(file, constants.O_WRONLY | constants.O_NONBLOCK).then(
          (writer) => writer.close(),
          () => undefined,
        ),
      ),
  );

export class HeldReads {
  #held: PromiseWithResolvers<void> | undefined;
  #waiting = Promise.withResolvers<void>();
  #reached = false;

  readonly read: TailReader = async (file, maxBytes) => {
    const held = this.#held;
    if (held !== undefined) {
      this.#reached = true;
      this.#waiting.resolve();
      await held.promise;
    }
    return readTailFromDisk(file, maxBytes);
  };

  /** Holds the reads from now on. */
  hold(): void {
    this.#held = Promise.withResolvers();
    if (this.#reached) {
      this.#reached = false;
      this.#waiting = Promise.withResolvers();
    }
  }

  /** Waits until a read is held, since the last hold that followed one. */
  readonly waiting: Effect.Effect<void> = Effect.promise(() => this.#waiting.promise);

  /** Lets the held reads go on, and the reads from now on. */
  release(): void {
    this.#held?.resolve();
    this.#held = undefined;
  }
}

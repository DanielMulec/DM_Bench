import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";
import { chmodSync, mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";

import type { TurnStart } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";

import {
  readLimit,
  ReportedConversation,
  ResumesAfterOutside,
  tailReads,
} from "./outside-turns.ts";
import type { Outside } from "./outside-turns.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";
import {
  answerLine,
  appendConversation,
  firstTurnOf,
  foldersOf,
  fromOutside,
  interruptNote,
  noMessagesFromOutside,
  outsideAnswer,
  padding,
  sizeName,
  stalledInPlaceOf,
  throwawayClaudeFolder,
  userLine,
  writeConversation,
} from "./test-support/conversation-lines.ts";
import type { Line } from "./test-support/conversation-lines.ts";

const [smallRead, , wideRead] = tailReads;

// What the first query of `second-turn.jsonl` delivered: its start, the user's message as Claude
// Code sent it back, and its answer.
const { conversationId, delivered, lastAnswer, ownMessage } = firstTurnOf("second-turn");

const workingFolder = "/Users/someone/code/app";
// In seconds since 1970, as `utimesSync` takes a time: 1 January 2026 and 1 January 2028.
const aYearAgo = 1_767_225_600;
const aYearAhead = 1_830_297_600;

const own: ReadonlyArray<Line> = [
  userLine(ownMessage, "Remember the code word teapot. Reply with the single word ok."),
  answerLine(lastAnswer, "ok"),
];

const interruptForToolUse = userLine(randomUUID(), [
  { type: "text", text: "[Request interrupted by user for tool use]" },
]);
const refusedToolCall = randomUUID();
const refusedToolUse = userLine(refusedToolCall, [
  {
    type: "tool_result",
    tool_use_id: "toolu_01",
    is_error: true,
    content:
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
  },
]);

/** Hands `conversation` a message Claude Code delivered, as the query does. */
const deliver = (conversation: ReportedConversation, message: SDKMessage) => {
  conversation.seen(message);
  if (message.type === "system" && message.subtype === "init") {
    conversation.startedOn(message.session_id);
  }
};

/** What a process that delivered `messages` reported, with Claude Code's own folders `folders`. */
const reporting = (folders: ClaudeCodeFolders, messages: ReadonlyArray<SDKMessage> = delivered) => {
  const conversation = new ReportedConversation(folders, workingFolder);
  for (const message of messages) {
    deliver(conversation, message);
  }
  return conversation;
};

/** An answer of the main agent's that the process delivered, under the id `uuid`. */
const answerDelivered = (uuid: UUID): SDKMessage => {
  const answer = delivered.find((message) => message.type === "assistant");
  return answer === undefined
    ? assert.fail("The recording delivered no answer.")
    : { ...answer, uuid };
};

const outsideIn = Effect.fnUntraced(function* (
  lines: ReadonlyArray<Line | string>,
  { halfWritten = "" } = {},
) {
  const claudeFolder = yield* throwawayClaudeFolder;
  writeConversation(claudeFolder, conversationId, lines, { halfWritten });
  return yield* reporting(foldersOf(claudeFolder)).wentOnOutside;
});

const nothing: Outside = { _tag: "Nothing" };
const resumeAtOf = (started: TurnStart) => started.resume?.resumeAt;
const wentOn = (resumeAt: string | null): Outside => ({ _tag: "WentOn", conversationId, resumeAt });

describe("a conversation that went on outside DM Bench, in the end of its file", () => {
  it.effect("is nothing from outside where the file ends with the process's own last message", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* outsideIn(own), nothing);
    }),
  );

  it.effect(
    "went on with a user's message and an answer from outside, and resumes at the conversation's end",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* outsideIn([...own, ...fromOutside]), wentOn(null));
      }),
  );

  it.effect(
    "with a note of an interrupt after the outside answer, resumes at that answer; also after a tool call Claude Code then refused",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* outsideIn([...own, ...fromOutside, interruptNote]),
          wentOn(outsideAnswer),
        );
        assert.deepStrictEqual(
          yield* outsideIn([...own, ...fromOutside, refusedToolUse, interruptForToolUse]),
          wentOn(outsideAnswer),
        );
      }),
  );

  it.effect(
    "resumes at a summary of a compaction after the outside answer that a note of an interrupt follows, and counts the summary with the note alone as nothing",
    () =>
      Effect.gen(function* () {
        const compacted = randomUUID();
        const summary = userLine(compacted, "This session is being continued…", {
          isCompactSummary: true,
        });

        assert.deepStrictEqual(
          yield* outsideIn([...own, ...fromOutside, summary, interruptNote]),
          wentOn(compacted),
        );
        assert.deepStrictEqual(yield* outsideIn([...own, summary, interruptNote]), nothing);
      }),
  );

  it.effect(
    "counts a refused tool call that no note of an interrupt for tool use follows as a message",
    () =>
      Effect.gen(function* () {
        const refusedAlone = yield* outsideIn([...own, refusedToolUse]);
        const refusedBeforeAPlainInterrupt = yield* outsideIn([
          ...own,
          refusedToolUse,
          interruptNote,
        ]);

        assert.deepStrictEqual(refusedAlone, wentOn(null));
        assert.deepStrictEqual(refusedBeforeAPlainInterrupt, wentOn(refusedToolCall));
      }),
  );

  for (const [what, lines] of [
    ...noMessagesFromOutside,
    [
      "a refused tool call and its note of an interrupt for tool use",
      [refusedToolUse, interruptForToolUse],
    ] as const,
  ]) {
    it.effect(`is nothing from outside with ${what} after the process's last message`, () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* outsideIn([...own, ...lines]), nothing);
      }),
    );
  }

  it.effect(
    "reads the file without a last line that is not ended, half written or whole JSON",
    () =>
      Effect.gen(function* () {
        const cut = JSON.stringify(fromOutside[0]).slice(0, 60);
        const whole = JSON.stringify(fromOutside[0]);

        assert.deepStrictEqual(yield* outsideIn(own, { halfWritten: cut }), nothing);
        assert.deepStrictEqual(yield* outsideIn(own, { halfWritten: whole }), nothing);
        assert.deepStrictEqual(
          yield* outsideIn([...own, ...fromOutside], { halfWritten: cut }),
          wentOn(null),
        );
      }),
  );

  for (const between of tailReads.slice(0, 2)) {
    it.effect(
      `finds a known id further back than ${sizeName(between)} in the wider read, which decides`,
      () =>
        Effect.gen(function* () {
          const far = [padding(between), padding(between / 4)];

          assert.deepStrictEqual(yield* outsideIn([...own, ...far, ...fromOutside]), wentOn(null));
          assert.deepStrictEqual(yield* outsideIn([...own, ...far, interruptNote]), nothing);
        }),
    );
  }

  it.effect("reads wider where the start of the first read cuts the process's last message", () =>
    Effect.gen(function* () {
      const longAnswer = answerLine(lastAnswer, "o".repeat(smallRead));

      assert.deepStrictEqual(
        yield* outsideIn([...own.slice(0, 1), longAnswer, ...fromOutside]),
        wentOn(null),
      );
    }),
  );

  it.effect(
    "decides on the first read where it holds a known id, also after older lines from outside",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* outsideIn([...fromOutside, padding(smallRead), ...own]),
          nothing,
        );
      }),
  );

  it.effect("is nothing from outside where no known id lies in the widest read", () =>
    Effect.gen(function* () {
      const beyond = Array.from({ length: 34 }, () => padding(wideRead / 32));

      assert.deepStrictEqual(yield* outsideIn([...own, ...beyond, ...fromOutside]), nothing);
    }),
  );

  it.effect(
    "is nothing from outside for a process that reported no message yet, a file that is missing and one that cannot be read",
    () =>
      Effect.gen(function* () {
        const claudeFolder = yield* throwawayClaudeFolder;
        const folders = foldersOf(claudeFolder);
        const noFolderOfProjects = yield* reporting(folders).wentOnOutside;
        mkdirSync(join(claudeFolder, "projects", "-Users-someone-code-app"), { recursive: true });
        const noFile = yield* reporting(folders).wentOnOutside;
        const file = writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
        const startOnly = delivered.filter((message) => message.type === "system");
        const reportedNone = yield* reporting(folders, startOnly).wentOnOutside;
        const readable = yield* reporting(folders).wentOnOutside;
        chmodSync(file, 0o000);
        const unreadable = yield* reporting(folders).wentOnOutside;
        chmodSync(file, 0o600);

        assert.deepStrictEqual(
          [noFolderOfProjects, noFile, reportedNone, unreadable],
          [nothing, nothing, nothing, nothing],
        );
        assert.deepStrictEqual(readable, wentOn(null));
      }),
  );

  it.effect("counts a look at the file longer than the limit as nothing from outside", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      const file = writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
      const conversation = reporting(foldersOf(claudeFolder));
      const beforeTheStall = yield* conversation.wentOnOutside;
      yield* stalledInPlaceOf(file);

      const looking = yield* Effect.forkChild(conversation.wentOnOutside);
      for (let waited = 0; looking.pollUnsafe() === undefined && waited < 30; waited += 1) {
        yield* TestClock.adjust("100 millis");
      }

      assert.deepStrictEqual(beforeTheStall, wentOn(null));
      assert.isDefined(looking.pollUnsafe(), `The look did not end within ${readLimit}.`);
      assert.deepStrictEqual(yield* Fiber.join(looking), nothing);
    }),
  );

  it.effect(
    "takes a message the process reported during the look as reported, and is nothing from outside where the process began another conversation meanwhile",
    () =>
      Effect.gen(function* () {
        const claudeFolder = yield* throwawayClaudeFolder;
        writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
        let meanwhile: (() => void) | undefined;
        const folders: ClaudeCodeFolders = {
          home: () => join(claudeFolder, "no-home"),
          configDir: () => {
            meanwhile?.();
            return claudeFolder;
          },
        };
        const anchored = reporting(folders);
        meanwhile = () => anchored.seen(answerDelivered(outsideAnswer));
        const anchoredMeanwhile = yield* anchored.wentOnOutside;
        const moved = reporting(folders);
        meanwhile = () => moved.startedOn(randomUUID());
        const movedMeanwhile = yield* moved.wentOnOutside;

        assert.deepStrictEqual([anchoredMeanwhile, movedMeanwhile], [nothing, nothing]);
      }),
  );

  it.effect(
    "trims CLAUDE_CONFIG_DIR: spaces alone name the home folder's .claude, and a padded folder that folder",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayClaudeFolder;
        writeConversation(join(home, ".claude"), conversationId, [...own, ...fromOutside]);
        const claudeFolder = yield* throwawayClaudeFolder;
        writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);

        const spaces = yield* reporting({ home: () => home, configDir: () => "   " }).wentOnOutside;
        const padded = yield* reporting({
          home: () => join(claudeFolder, "no-home"),
          configDir: () => ` ${claudeFolder} `,
        }).wentOnOutside;

        assert.deepStrictEqual([spaces, padded], [wentOn(null), wentOn(null)]);
      }),
  );

  it.effect("reads the newest of the conversation's files among the folders of projects", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      const older = writeConversation(claudeFolder, conversationId, [...own, ...fromOutside], {
        project: "-Users-someone-older",
      });
      utimesSync(older, aYearAgo, aYearAgo);
      writeConversation(claudeFolder, conversationId, own);

      assert.deepStrictEqual(yield* reporting(foldersOf(claudeFolder)).wentOnOutside, nothing);
    }),
  );

  it.effect(
    "finds the file once for the process and reads it anew at each ask, under the home folder's .claude without CLAUDE_CONFIG_DIR",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayClaudeFolder;
        const claudeFolder = join(home, ".claude");
        writeConversation(claudeFolder, conversationId, own);
        const conversation = reporting({ home: () => home, configDir: () => undefined });
        const before = yield* conversation.wentOnOutside;
        writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
        const newer = writeConversation(claudeFolder, conversationId, own, {
          project: "-Users-someone-newer",
        });
        utimesSync(newer, aYearAhead, aYearAhead);
        const after = yield* conversation.wentOnOutside;

        assert.deepStrictEqual(before, nothing);
        assert.deepStrictEqual(after, wentOn(null));
      }),
  );

  it.effect("takes no message of a subagent the process reported as its own", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      const subagents = delivered.flatMap((message) =>
        message.type === "assistant" ? [{ ...message, parent_tool_use_id: "toolu_01" }] : [],
      );
      writeConversation(claudeFolder, conversationId, [
        answerLine(lastAnswer, "ok"),
        ...fromOutside,
      ]);
      const started = delivered.filter((message) => message.type === "system");

      assert.deepStrictEqual(
        yield* reporting(foldersOf(claudeFolder), [...started, ...subagents]).wentOnOutside,
        nothing,
      );
    }),
  );
});

describe("where the next process of a conversation resumes after one ended for messages from outside", () => {
  const start: TurnStart = {
    workingFolder,
    message: { id: SessionItemId.make(randomUUID()), text: "Hello", images: [] },
    resume: { conversationId, resumeAt: lastAnswer },
    title: null,
    permissionMode: "askForApproval",
    plan: false,
    picks: {},
    todoList: [],
  };
  /** A process's conversation, its file holding `lines` after its own messages, noted for its messages from outside. */
  const noted = Effect.fnUntraced(function* (lines: ReadonlyArray<Line>) {
    const claudeFolder = yield* throwawayClaudeFolder;
    const file = writeConversation(claudeFolder, conversationId, [...own, ...lines]);
    const conversation = reporting(foldersOf(claudeFolder));
    const outside = yield* conversation.wentOnOutside;
    const resumes = new ResumesAfterOutside();
    if (outside._tag === "Nothing") {
      return assert.fail("The file held nothing from outside.");
    }
    resumes.note(outside, conversation);
    return { file, conversation, resumes };
  });

  it.effect(
    "places the resume of the next start of that conversation alone as the file does, once",
    () =>
      Effect.gen(function* () {
        const { resumes } = yield* noted([...fromOutside, interruptNote]);
        const otherConversation: TurnStart = {
          ...start,
          resume: { conversationId: randomUUID(), resumeAt: null },
        };

        assert.deepStrictEqual(yield* resumes.startOf(otherConversation), otherConversation);
        assert.deepStrictEqual(resumeAtOf(yield* resumes.startOf(start)), outsideAnswer);
        assert.deepStrictEqual(yield* resumes.startOf(start), start);
      }),
  );

  it.effect(
    "reads the file again as the process starts: an exchange from outside after the note is in what it resumes",
    () =>
      Effect.gen(function* () {
        const laterAnswer = randomUUID();
        const later = [userLine(randomUUID(), "And one more word."), answerLine(laterAnswer, "ok")];
        const ended = yield* noted([...fromOutside, interruptNote]);
        appendConversation(ended.file, later);
        const interrupted = yield* noted([...fromOutside, interruptNote]);
        appendConversation(interrupted.file, [...later, interruptNote]);

        assert.strictEqual(resumeAtOf(yield* ended.resumes.startOf(start)), null);
        assert.strictEqual(resumeAtOf(yield* interrupted.resumes.startOf(start)), laterAnswer);
      }),
  );

  it.effect("resumes at the conversation's end where the read as it starts finds no place", () =>
    Effect.gen(function* () {
      const { file, resumes } = yield* noted([...fromOutside, interruptNote]);
      chmodSync(file, 0o000);
      const started = yield* resumes.startOf(start);
      chmodSync(file, 0o600);

      assert.strictEqual(resumeAtOf(started), null);
    }),
  );

  it.effect(
    "keeps the start as it is once the process took the Turn or found nothing, reported a message since, or began another conversation",
    () =>
      Effect.gen(function* () {
        const forgotten = yield* noted(fromOutside);
        forgotten.resumes.forget(forgotten.conversation);
        const reportedSince = yield* noted(fromOutside);
        reportedSince.conversation.seen(answerDelivered(randomUUID()));
        const movedSince = yield* noted(fromOutside);
        movedSince.conversation.startedOn(randomUUID());

        assert.deepStrictEqual(
          [
            yield* forgotten.resumes.startOf(start),
            yield* reportedSince.resumes.startOf(start),
            yield* movedSince.resumes.startOf(start),
          ],
          [start, start, start],
        );
      }),
  );
});

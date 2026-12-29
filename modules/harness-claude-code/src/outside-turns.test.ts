import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";

import type { TurnStart } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";

import { ConversationFile, PlacesAfterOutside, tailReads } from "./outside-turns.ts";
import type { Outside } from "./outside-turns.ts";
import { readRecording } from "./recordings.ts";
import { recordedOf } from "./replay/recorded.ts";
import {
  answerLine,
  foldersOf,
  fromOutside,
  interruptNote,
  noMessagesFromOutside,
  outsideAnswer,
  padding,
  throwawayClaudeFolder,
  userLine,
  writeConversation,
} from "./test-support/conversation-lines.ts";
import type { Line } from "./test-support/conversation-lines.ts";

const [smallRead, read, wideRead] = tailReads;

// What the first query of `second-turn.jsonl` delivered: its start, the user's message as Claude
// Code sent it back, and its answer.
const delivered: ReadonlyArray<SDKMessage> =
  recordedOf(readRecording("second-turn")).queries[0]?.entries.flatMap((entry) =>
    "out" in entry ? [entry.out] : [],
  ) ?? [];
const conversationId = "7a0f6c63-a163-418b-b649-53bf1c2144b2";
const ownMessage = "c3c76a68-2766-4443-b694-86c3f8dce602";
const ownAnswer = "743f25b5-aa5b-40ac-a47b-a4a7bebb20b1";

const workingFolder = "/Users/someone/code/app";
// In seconds since 1970, as `utimesSync` takes a time: 1 January 2026 and 1 January 2028.
const aYearAgo = 1_767_225_600;
const aYearAhead = 1_830_297_600;

const own: ReadonlyArray<Line> = [
  userLine(ownMessage, "Remember the code word teapot. Reply with the single word ok."),
  answerLine(ownAnswer, "ok"),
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

/** The file of a process's conversation under `claudeFolder`, for a process that delivered `messages`. */
const fileSeeing = (claudeFolder: string, messages: ReadonlyArray<SDKMessage> = delivered) => {
  const conversation = new ConversationFile(foldersOf(claudeFolder), workingFolder);
  for (const message of messages) {
    conversation.seen(message);
  }
  return conversation;
};

const outsideIn = Effect.fnUntraced(function* (lines: ReadonlyArray<Line | string>) {
  const claudeFolder = yield* throwawayClaudeFolder;
  writeConversation(claudeFolder, conversationId, lines);
  return yield* fileSeeing(claudeFolder).wentOnOutside;
});

const nothing: Outside = { _tag: "Nothing" };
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

  it.effect("reads the file without a last line that is half written", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      const halfWritten = JSON.stringify(fromOutside[0]).slice(0, 60);
      writeConversation(claudeFolder, conversationId, own, { halfWritten });
      const halfAfterOwn = yield* fileSeeing(claudeFolder).wentOnOutside;
      writeConversation(claudeFolder, conversationId, [...own, ...fromOutside], { halfWritten });
      const halfAfterOutside = yield* fileSeeing(claudeFolder).wentOnOutside;

      assert.deepStrictEqual(halfAfterOwn, nothing);
      assert.deepStrictEqual(halfAfterOutside, wentOn(null));
    }),
  );

  for (const [what, between] of [
    ["16 KB", smallRead],
    ["2 MB", read],
  ] as const) {
    it.effect(`finds a known id further back than ${what} in the wider read, which decides`, () =>
      Effect.gen(function* () {
        const far = [padding(between), padding(between / 4)];

        assert.deepStrictEqual(yield* outsideIn([...own, ...far, ...fromOutside]), wentOn(null));
        assert.deepStrictEqual(yield* outsideIn([...own, ...far, interruptNote]), nothing);
      }),
    );
  }

  it.effect("reads wider where the start of the first read cuts the process's last message", () =>
    Effect.gen(function* () {
      const longAnswer = answerLine(ownAnswer, "o".repeat(smallRead));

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
        const noFolderOfProjects = yield* fileSeeing(claudeFolder).wentOnOutside;
        mkdirSync(join(claudeFolder, "projects", "-Users-someone-code-app"), { recursive: true });
        const noFile = yield* fileSeeing(claudeFolder).wentOnOutside;
        const file = writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
        const startOnly = delivered.filter((message) => message.type === "system");
        const reportedNone = yield* fileSeeing(claudeFolder, startOnly).wentOnOutside;
        const readable = yield* fileSeeing(claudeFolder).wentOnOutside;
        chmodSync(file, 0o000);
        const unreadable = yield* fileSeeing(claudeFolder).wentOnOutside;
        chmodSync(file, 0o600);

        assert.deepStrictEqual(
          [noFolderOfProjects, noFile, reportedNone, unreadable],
          [nothing, nothing, nothing, nothing],
        );
        assert.deepStrictEqual(readable, wentOn(null));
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

      assert.deepStrictEqual(yield* fileSeeing(claudeFolder).wentOnOutside, nothing);
    }),
  );

  it.effect(
    "finds the file once for the process and reads it anew at each ask, under the home folder's .claude without CLAUDE_CONFIG_DIR",
    () =>
      Effect.gen(function* () {
        const home = yield* throwawayClaudeFolder;
        const claudeFolder = join(home, ".claude");
        writeConversation(claudeFolder, conversationId, own);
        const conversation = new ConversationFile(
          { home: () => home, configDir: () => undefined },
          workingFolder,
        );
        for (const message of delivered) {
          conversation.seen(message);
        }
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
        answerLine(ownAnswer, "ok"),
        ...fromOutside,
      ]);
      const started = delivered.filter((message) => message.type === "system");

      assert.deepStrictEqual(
        yield* fileSeeing(claudeFolder, [...started, ...subagents]).wentOnOutside,
        nothing,
      );
    }),
  );
});

describe("the place a new process resumes at after one whose conversation went on outside", () => {
  const start: TurnStart = {
    workingFolder,
    message: { id: SessionItemId.make(randomUUID()), text: "Hello", images: [] },
    resume: { conversationId, resumeAt: ownAnswer },
    title: null,
    permissionMode: "askForApproval",
    plan: false,
    picks: {},
    todoList: [],
  };

  it("holds for the next start of that conversation alone, once", () => {
    const places = new PlacesAfterOutside();
    places.note({ _tag: "WentOn", conversationId, resumeAt: outsideAnswer });
    const otherConversation = {
      ...start,
      resume: { conversationId: randomUUID(), resumeAt: null },
    };

    assert.deepStrictEqual(places.take(otherConversation), otherConversation);
    assert.deepStrictEqual(places.take(start).resume, { conversationId, resumeAt: outsideAnswer });
    assert.deepStrictEqual(places.take(start), start);
  });

  it("resumes at the conversation's end where the file ended on a message, and is forgotten once the process took the Turn", () => {
    const places = new PlacesAfterOutside();
    places.note({ _tag: "WentOn", conversationId, resumeAt: null });
    const atTheEnd = places.take(start).resume;
    places.note({ _tag: "WentOn", conversationId, resumeAt: outsideAnswer });
    places.forget(conversationId);

    assert.deepStrictEqual(atTheEnd, { conversationId, resumeAt: null });
    assert.deepStrictEqual(places.take(start), start);
  });
});

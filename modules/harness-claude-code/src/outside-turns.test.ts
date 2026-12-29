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

import { readLimit, readTailFromDisk, resumePlaceOf, tailReads } from "./conversation-file.ts";
import type { TailReader } from "./conversation-file.ts";
import { OutsideTurns, ReportedConversation } from "./outside-turns.ts";
import type { Outside } from "./outside-turns.ts";
import type { ClaudeCodeFolders } from "./project-trust.ts";
import {
  answerLine,
  appendConversation,
  firstTurnOf,
  foldersOf,
  fromOutside,
  HeldReads,
  interruptNote,
  noMessagesFromOutside,
  outsideAnswer,
  padding,
  pipeInPlaceOf,
  sizeName,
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
const refusedToolUse = userLine(randomUUID(), [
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
const reporting = (
  folders: ClaudeCodeFolders,
  messages: ReadonlyArray<SDKMessage> = delivered,
  readTail: TailReader = readTailFromDisk,
) => {
  const conversation = new ReportedConversation(folders, workingFolder, readTail);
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

const tagOf = (outside: Outside) => outside._tag;

const outsideIn = Effect.fnUntraced(function* (
  lines: ReadonlyArray<Line | string>,
  { halfWritten = "" } = {},
) {
  const claudeFolder = yield* throwawayClaudeFolder;
  writeConversation(claudeFolder, conversationId, lines, { halfWritten });
  return tagOf(yield* reporting(foldersOf(claudeFolder)).wentOnOutside);
});

const resumeAtOf = (started: TurnStart) => started.resume?.resumeAt;

describe("a conversation that went on outside DM Bench, in the end of its file", () => {
  it.effect("is up to date where the file ends with the process's own last message", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* outsideIn(own), "UpToDate");
    }),
  );

  it.effect("went on with a user's message and an answer from outside, in the file it read", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      const file = writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);

      assert.deepStrictEqual(yield* reporting(foldersOf(claudeFolder)).wentOnOutside, {
        _tag: "WentOn",
        conversationId,
        file,
      });
    }),
  );

  it.effect(
    "went on where a note of an interrupt follows the outside answer, also after a tool call Claude Code then refused, and where a summary of a compaction stands between",
    () =>
      Effect.gen(function* () {
        const summary = userLine(randomUUID(), "This session is being continued…", {
          isCompactSummary: true,
        });

        assert.deepStrictEqual(
          [
            yield* outsideIn([...own, ...fromOutside, interruptNote]),
            yield* outsideIn([...own, ...fromOutside, refusedToolUse, interruptForToolUse]),
            yield* outsideIn([...own, ...fromOutside, summary, interruptNote]),
            yield* outsideIn([...own, refusedToolUse]),
            yield* outsideIn([...own, refusedToolUse, interruptNote]),
          ],
          ["WentOn", "WentOn", "WentOn", "WentOn", "WentOn"],
        );
        assert.strictEqual(yield* outsideIn([...own, summary, interruptNote]), "UpToDate");
      }),
  );

  for (const [what, lines] of [
    ...noMessagesFromOutside,
    [
      "a refused tool call and its note of an interrupt for tool use",
      [refusedToolUse, interruptForToolUse],
    ] as const,
  ]) {
    it.effect(`is up to date with ${what} after the process's last message`, () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* outsideIn([...own, ...lines]), "UpToDate");
      }),
    );
  }

  it.effect(
    "reads the file without a last line that is not ended, half written or whole JSON",
    () =>
      Effect.gen(function* () {
        const cut = JSON.stringify(fromOutside[0]).slice(0, 60);
        const whole = JSON.stringify(fromOutside[0]);

        assert.deepStrictEqual(
          [
            yield* outsideIn(own, { halfWritten: cut }),
            yield* outsideIn(own, { halfWritten: whole }),
            yield* outsideIn([...own, ...fromOutside], { halfWritten: cut }),
          ],
          ["UpToDate", "UpToDate", "WentOn"],
        );
      }),
  );

  for (const between of tailReads.slice(0, 2)) {
    it.effect(
      `finds a known id further back than ${sizeName(between)} in the wider read, which decides`,
      () =>
        Effect.gen(function* () {
          const far = [padding(between), padding(between / 4)];

          assert.strictEqual(yield* outsideIn([...own, ...far, ...fromOutside]), "WentOn");
          assert.strictEqual(yield* outsideIn([...own, ...far, interruptNote]), "UpToDate");
        }),
    );
  }

  it.effect("reads wider where the start of the first read cuts the process's last message", () =>
    Effect.gen(function* () {
      const longAnswer = answerLine(lastAnswer, "o".repeat(smallRead));

      assert.strictEqual(
        yield* outsideIn([...own.slice(0, 1), longAnswer, ...fromOutside]),
        "WentOn",
      );
    }),
  );

  it.effect(
    "decides on the first read where it holds a known id, also after older lines from outside",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(
          yield* outsideIn([...fromOutside, padding(smallRead), ...own]),
          "UpToDate",
        );
      }),
  );

  it.effect("tells nothing where no known id lies in the widest read", () =>
    Effect.gen(function* () {
      const beyond = Array.from({ length: 34 }, () => padding(wideRead / 32));

      assert.strictEqual(yield* outsideIn([...own, ...beyond, ...fromOutside]), "Inconclusive");
    }),
  );

  it.effect(
    "tells nothing for a process that reported no message yet, a file that is missing, one that cannot be read, and a pipe in its place, which it does not wait on",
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
        const conversation = reporting(folders);
        const readable = yield* conversation.wentOnOutside;
        chmodSync(file, 0o000);
        const unreadable = yield* reporting(folders).wentOnOutside;
        chmodSync(file, 0o600);
        yield* pipeInPlaceOf(file);
        const pipe = yield* conversation.wentOnOutside;

        assert.deepStrictEqual(
          [noFolderOfProjects, noFile, reportedNone, unreadable, pipe].map(tagOf),
          ["Inconclusive", "Inconclusive", "Inconclusive", "Inconclusive", "Inconclusive"],
        );
        assert.strictEqual(tagOf(readable), "WentOn");
      }),
  );

  it.effect("tells nothing of a look at the file longer than the limit", () =>
    Effect.gen(function* () {
      const claudeFolder = yield* throwawayClaudeFolder;
      writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
      const reads = new HeldReads();
      const conversation = reporting(foldersOf(claudeFolder), delivered, reads.read);
      reads.hold();

      const looking = yield* Effect.forkChild(conversation.wentOnOutside);
      yield* reads.waiting;
      for (let waited = 0; looking.pollUnsafe() === undefined && waited < 30; waited += 1) {
        yield* TestClock.adjust("100 millis");
      }
      reads.release();

      assert.isDefined(looking.pollUnsafe(), `The look did not end within ${readLimit}.`);
      assert.strictEqual(tagOf(yield* Fiber.join(looking)), "Inconclusive");
    }),
  );

  it.effect(
    "takes a message the process reported during the look as reported, and tells nothing where the process began another conversation meanwhile",
    () =>
      Effect.gen(function* () {
        const claudeFolder = yield* throwawayClaudeFolder;
        writeConversation(claudeFolder, conversationId, [...own, ...fromOutside]);
        const reads = new HeldReads();
        const anchored = reporting(foldersOf(claudeFolder), delivered, reads.read);
        const moved = reporting(foldersOf(claudeFolder), delivered, reads.read);
        reads.hold();

        const anchoring = yield* Effect.forkChild(anchored.wentOnOutside);
        const moving = yield* Effect.forkChild(moved.wentOnOutside);
        yield* reads.waiting;
        anchored.seen(answerDelivered(outsideAnswer));
        moved.startedOn(randomUUID());
        reads.release();

        assert.deepStrictEqual(
          [tagOf(yield* Fiber.join(anchoring)), tagOf(yield* Fiber.join(moving))],
          ["UpToDate", "Inconclusive"],
        );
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

        assert.deepStrictEqual([spaces, padded].map(tagOf), ["WentOn", "WentOn"]);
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

      assert.strictEqual(
        tagOf(yield* reporting(foldersOf(claudeFolder)).wentOnOutside),
        "UpToDate",
      );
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

        assert.deepStrictEqual([before, after].map(tagOf), ["UpToDate", "WentOn"]);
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

      assert.strictEqual(
        tagOf(yield* reporting(foldersOf(claudeFolder), [...started, ...subagents]).wentOnOutside),
        "Inconclusive",
      );
    }),
  );
});

describe("where a new process resumes after one ended for messages from outside", () => {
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

  /** The conversation's file holding `lines` after the process's own, noted for its messages from outside. */
  const noted = Effect.fnUntraced(function* (
    lines: ReadonlyArray<Line>,
    readTail: TailReader = readTailFromDisk,
  ) {
    const claudeFolder = yield* throwawayClaudeFolder;
    const file = writeConversation(claudeFolder, conversationId, [...own, ...lines]);
    const outside = new OutsideTurns(foldersOf(claudeFolder), readTail);
    const conversation = reporting(foldersOf(claudeFolder));
    const seen = yield* conversation.wentOnOutside;
    if (seen._tag !== "WentOn") {
      return assert.fail("The file held nothing from outside.");
    }
    outside.note(seen, conversation);
    return { file, conversation, outside };
  });

  const placeAfter = Effect.fnUntraced(function* (lines: ReadonlyArray<Line>) {
    const { outside } = yield* noted(lines);
    return resumeAtOf(yield* outside.startOf(start));
  });

  it.effect(
    "resumes at the conversation's end where it ends on a message, else at the message before its trailing notes of an interrupt, a summary of a compaction among them",
    () =>
      Effect.gen(function* () {
        const compacted = randomUUID();
        const summary = userLine(compacted, "This session is being continued…", {
          isCompactSummary: true,
        });
        const meta = userLine(randomUUID(), "<local-command-caveat>Caveat</local-command-caveat>", {
          isMeta: true,
        });

        assert.deepStrictEqual(
          [
            yield* placeAfter(fromOutside),
            yield* placeAfter([...fromOutside, interruptNote]),
            yield* placeAfter([...fromOutside, refusedToolUse, interruptForToolUse]),
            yield* placeAfter([...fromOutside, summary, interruptNote]),
            yield* placeAfter([...fromOutside, meta, interruptNote]),
          ],
          [null, outsideAnswer, outsideAnswer, compacted, outsideAnswer],
        );
      }),
  );

  it.effect(
    "follows the chain of parentUuid from the last message, past lines that are no message, not the order of the file",
    () =>
      Effect.gen(function* () {
        const ownUser = randomUUID();
        const ownAnswer = randomUUID();
        const onTheChain = randomUUID();
        const turnDuration = randomUUID();
        const branched = [
          userLine(ownUser, "Hello.", { parentUuid: null }),
          answerLine(ownAnswer, "Hello.", { parentUuid: ownUser }),
          answerLine(onTheChain, "A", { parentUuid: ownAnswer }),
          answerLine(randomUUID(), "B", { parentUuid: ownAnswer }),
          { type: "system", subtype: "turn_duration", uuid: turnDuration, parentUuid: onTheChain },
          userLine(randomUUID(), [{ type: "text", text: "[Request interrupted by user]" }], {
            parentUuid: turnDuration,
          }),
        ];

        assert.strictEqual(yield* placeAfter(branched), onTheChain);
      }),
  );

  it.effect(
    "follows the chain from the last message that is no meta line, not from a meta line on another branch written after it",
    () =>
      Effect.gen(function* () {
        const active = randomUUID();
        const other = randomUUID();
        const branched = [
          answerLine(other, "B", { parentUuid: lastAnswer }),
          answerLine(active, "A", { parentUuid: lastAnswer }),
          userLine(randomUUID(), [{ type: "text", text: "[Request interrupted by user]" }], {
            parentUuid: active,
          }),
          userLine(randomUUID(), "<local-command-caveat>Caveat</local-command-caveat>", {
            parentUuid: other,
            isMeta: true,
          }),
        ];

        assert.strictEqual(yield* placeAfter(branched), active);
      }),
  );

  it.effect(
    "reads wider where the chain leaves the first read before its place, and needs no line of the process's",
    () =>
      Effect.gen(function* () {
        const answer = randomUUID();
        const interrupted = [
          answerLine(answer, "A", { parentUuid: ownMessage }),
          padding(smallRead),
          userLine(randomUUID(), [{ type: "text", text: "[Request interrupted by user]" }], {
            parentUuid: answer,
          }),
        ];
        const claudeFolder = yield* throwawayClaudeFolder;
        const beyond = Array.from({ length: 34 }, () => padding(wideRead / 32));
        const file = writeConversation(claudeFolder, conversationId, [
          ...own,
          ...beyond,
          ...fromOutside,
          interruptNote,
        ]);

        assert.strictEqual(yield* placeAfter(interrupted), answer);
        assert.strictEqual(
          yield* resumePlaceOf(file, readTailFromDisk, conversationId),
          outsideAnswer,
        );
      }),
  );

  it.effect(
    "resumes at the conversation's end where the place is no UUID, and where the file cannot be read or is a pipe",
    () =>
      Effect.gen(function* () {
        const malformed = yield* placeAfter([
          ...fromOutside,
          answerLine("not-a-uuid", "ok"),
          interruptNote,
        ]);
        const unreadable = yield* noted([...fromOutside, interruptNote]);
        chmodSync(unreadable.file, 0o000);
        const notRead = resumeAtOf(yield* unreadable.outside.startOf(start));
        chmodSync(unreadable.file, 0o600);
        const piped = yield* noted([...fromOutside, interruptNote]);
        yield* pipeInPlaceOf(piped.file);
        const pipe = resumeAtOf(yield* piped.outside.startOf(start));

        assert.deepStrictEqual([malformed, notRead, pipe], [null, null, null]);
      }),
  );

  it.effect(
    "places the resume of the next start of that conversation alone, once, as the file is as it starts, also after the process reported a message or began another conversation",
    () =>
      Effect.gen(function* () {
        const laterAnswer = randomUUID();
        const later = [userLine(randomUUID(), "And one more word."), answerLine(laterAnswer, "ok")];
        const otherConversation: TurnStart = {
          ...start,
          resume: { conversationId: randomUUID(), resumeAt: null },
        };
        const once = yield* noted([...fromOutside, interruptNote]);
        const grown = yield* noted([...fromOutside, interruptNote]);
        appendConversation(grown.file, [...later, interruptNote]);
        const reportedSince = yield* noted([...fromOutside, interruptNote]);
        reportedSince.conversation.seen(answerDelivered(randomUUID()));
        reportedSince.conversation.startedOn(randomUUID());

        assert.deepStrictEqual(yield* once.outside.startOf(otherConversation), otherConversation);
        assert.strictEqual(resumeAtOf(yield* once.outside.startOf(start)), outsideAnswer);
        assert.deepStrictEqual(yield* once.outside.startOf(start), start);
        assert.strictEqual(resumeAtOf(yield* grown.outside.startOf(start)), laterAnswer);
        assert.strictEqual(resumeAtOf(yield* reportedSince.outside.startOf(start)), outsideAnswer);
      }),
  );

  it.effect(
    "keeps the start as it is once the process took the Turn or found none from outside, and keeps the note where the read as it starts is cut off",
    () =>
      Effect.gen(function* () {
        const forgotten = yield* noted(fromOutside);
        forgotten.outside.forget(forgotten.conversation);
        const reads = new HeldReads();
        const stopped = yield* noted([...fromOutside, interruptNote], reads.read);
        reads.hold();
        const starting = yield* Effect.forkChild(stopped.outside.startOf(start));
        yield* reads.waiting;
        yield* Fiber.interrupt(starting);
        reads.release();

        assert.deepStrictEqual(yield* forgotten.outside.startOf(start), start);
        assert.strictEqual(resumeAtOf(yield* stopped.outside.startOf(start)), outsideAnswer);
      }),
  );
});

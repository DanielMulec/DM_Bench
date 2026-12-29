import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { HostClient } from "@dm-bench/core/client";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Logger, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";

import { readTailFromDisk, tailReads } from "./conversation-file.ts";
import type { TailReader } from "./conversation-file.ts";
import { recordedMessages } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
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
  outsideAnswerWord,
  outsideWord,
  padding,
  sizeName,
  throwawayClaudeFolder,
  userLine,
  writeConversation,
} from "./test-support/conversation-lines.ts";
import type { FirstTurn, Line } from "./test-support/conversation-lines.ts";
import {
  answersOf,
  commandsNamed,
  connect,
  hostOn,
  noting,
  playUntil,
  send,
  startSession,
  taskOpen,
  throwawayDataFolder,
  turnsEnded,
  untilCommandListed,
  untilDeclared,
} from "./test-support/next-message.ts";
import type { NotingOptions } from "./test-support/next-message.ts";

const secondTurn = firstTurnOf("second-turn");
const slashRename = firstTurnOf("slash-rename");
const backgroundCommand = firstTurnOf("background-command-finished");

type Played = ReturnType<typeof noting>;

/** The recording's second query as a new one plays it, resuming at `resumeAt`, null for none. */
const secondQueryResumingAt = (resumeAt: string | null): PlaybackOptions => ({
  startedWith: (start, query) => (query === 1 ? { ...start, resumeSessionAt: resumeAt } : start),
});

/**
 * A Session on `turn`'s recording whose first Turn has ended, with Claude Code's own folder a
 * throwaway one; then the conversation's file: the process's first message and last answer,
 * unless `withOwn` is false, then `after`.
 */
const afterTheFirstTurn = Effect.fnUntraced(function* (
  turn: FirstTurn,
  played: Played,
  after: ReadonlyArray<Line | string>,
  {
    halfWritten = "",
    whenEnded = turnsEnded(1),
    withOwn = true,
    readTail = readTailFromDisk,
  }: {
    readonly halfWritten?: string;
    readonly whenEnded?: (whole: WholeSession) => boolean;
    readonly withOwn?: boolean;
    readonly readTail?: TailReader;
  } = {},
) {
  const [first = ""] = recordedMessages(turn.recording);
  const claudeFolder = yield* throwawayClaudeFolder;
  const client = yield* connect(
    yield* hostOn(yield* throwawayDataFolder, played.sdk, {
      folders: foldersOf(claudeFolder),
      readTail,
    }),
  );
  const sessionId = yield* startSession(client, turn.recording);
  yield* untilDeclared(client, sessionId);
  const ownMessage = yield* send(client, sessionId, first);
  yield* playUntil(client, sessionId, whenEnded);
  const own = withOwn ? [userLine(ownMessage, first), answerLine(turn.lastAnswer, "ok")] : [];
  const file = writeConversation(claudeFolder, turn.conversationId, [...own, ...after], {
    halfWritten,
  });
  return { client, sessionId, file };
});

const sendAndEnd = (client: HostClient, sessionId: SessionId, text: string, turns: number) =>
  Effect.andThen(send(client, sessionId, text), playUntil(client, sessionId, turnsEnded(turns)));

/** `played`, doing `whenEnded` as the messages of its first query end, before a next query starts. */
const doingAsTheFirstQueryEnds = (played: Played, whenEnded: () => void): Played => {
  let queries = 0;
  return {
    ...played,
    sdk: {
      ...played.sdk,
      query: (params) =>
        Effect.map(played.sdk.query(params), (running) => {
          queries += 1;
          return queries > 1
            ? running
            : {
                ...running,
                messages: running.messages.pipe(Stream.ensuring(Effect.sync(whenEnded))),
              };
        }),
    },
  };
};

const contentsOf = (whole: WholeSession): ReadonlyArray<string> =>
  whole.items.map((item) => JSON.stringify(item.content));

const messagesOf = (whole: WholeSession): ReadonlyArray<string> =>
  whole.items.flatMap((item) => (item.content._tag === "UserMessage" ? [item.content.text] : []));

const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason);

const logged: Array<string> = [];
const keepingTheLog = Logger.layer(
  [
    Logger.make(({ message }) => {
      const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
      logged.push(parts.map((part) => JSON.stringify(part)).join(" "));
    }),
  ],
  { mergeWithExisting: true },
);

describe("a conversation that went on outside DM Bench while its process sat idle", () => {
  const [first = "", second = ""] = recordedMessages(secondTurn.recording);

  it.effect(
    "a file that ends with the process's own last message: the next Turn runs on the running query",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording);
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, []);

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a file that gained a user's message and an answer from outside: the running query is ended, the next Turn runs on a new query that resumes with no place named, and the Session Record holds nothing of the outside messages",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording, secondQueryResumingAt(null));
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside);

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ resume, resumeAt }) => ({ resume, resumeAt })),
          [
            { resume: null, resumeAt: null },
            { resume: secondTurn.conversationId, resumeAt: null },
          ],
        );
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
        assert.deepStrictEqual(messagesOf(whole), [first, second]);
        assert.isFalse(
          contentsOf(whole).some(
            (content) => content.includes(outsideWord) || content.includes(outsideAnswerWord),
          ),
        );
      }),
  );

  it.effect(
    "the same file with a note of an interrupt after the outside answer: the new query resumes at the outside answer",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording, secondQueryResumingAt(outsideAnswer));
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, [
          ...fromOutside,
          interruptNote,
        ]);

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.strictEqual(played.started[1]?.resumeAt, outsideAnswer);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "an exchange from outside after the ask and before the new query starts: the new query resumes after it, at the conversation's end",
    () =>
      Effect.gen(function* () {
        const later = [
          userLine(randomUUID(), "And one more word."),
          answerLine(randomUUID(), "ok"),
        ];
        const written = { file: "" };
        const played = doingAsTheFirstQueryEnds(
          noting(secondTurn.recording, secondQueryResumingAt(null)),
          () => appendConversation(written.file, later),
        );
        const { client, sessionId, file } = yield* afterTheFirstTurn(secondTurn, played, [
          ...fromOutside,
          interruptNote,
        ]);
        written.file = file;

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.strictEqual(played.started[1]?.resumeAt, null);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  for (const [what, secondRead, resumeAt] of [
    [
      "cannot read the file: the new query still resumes at the conversation's end",
      () => Promise.reject(new Error("The file cannot be read.")),
      null,
    ],
    [
      "finds the process's last message last: the note is forgotten, and the new query resumes where DM Bench saw last",
      (file: string, maxBytes: number) =>
        readTailFromDisk(file, maxBytes).then((read) => ({
          ...read,
          lines: read.lines.slice(0, 2),
        })),
      secondTurn.lastAnswer,
    ],
  ] as const) {
    it.effect(`an ask again after one that found messages from outside, which ${what}`, () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const read = yield* Deferred.make<void>();
        const counted = { programReads: 0, fileReads: 0 };
        const readTail: TailReader = (file, maxBytes) => {
          counted.fileReads += 1;
          return counted.fileReads === 2
            ? secondRead(file, maxBytes)
            : readTailFromDisk(file, maxBytes);
        };
        const readsTheProgram: NotingOptions = {
          beforeProgramRead: Effect.suspend(() => {
            counted.programReads += 1;
            return counted.programReads === 1
              ? Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(read))
              : Effect.void;
          }),
        };
        const played = noting(
          secondTurn.recording,
          {
            startedWith: (start, query) =>
              query === 1
                ? { ...start, model: "sonnet", effort: "low", resumeSessionAt: resumeAt }
                : start,
          },
          readsTheProgram,
        );
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside, {
          readTail,
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        played.replaceProgram();
        const sending = yield* Effect.forkChild(send(client, sessionId, second));
        yield* Deferred.await(reading);
        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* Deferred.succeed(read, undefined);
        yield* Fiber.join(sending);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(counted.programReads, 2);
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map((started) => started.resumeAt),
          [null, resumeAt],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
    );
  }

  it.effect(
    "a Stop while the new query's place is read: no query starts, the Turn ends as interrupted, and the next message's query still resumes at the conversation's end",
    () =>
      Effect.gen(function* () {
        const reads = new HeldReads();
        const played = doingAsTheFirstQueryEnds(
          noting(secondTurn.recording, secondQueryResumingAt(null)),
          () => reads.hold(),
        );
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside, {
          readTail: reads.read,
        });

        const sending = yield* Effect.forkChild(send(client, sessionId, second));
        yield* reads.waiting;
        yield* Fiber.join(sending);
        yield* client.StopTurn({ sessionId });
        const stopped = yield* playUntil(client, sessionId, turnsEnded(2));
        const queriesWhenStopped = played.queries();
        reads.release();
        const whole = yield* sendAndEnd(client, sessionId, second, 3);

        assert.deepStrictEqual(queriesWhenStopped, { started: 1, ended: 1 });
        assert.deepStrictEqual(endsOf(stopped), ["completed", "interrupted"]);
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map((started) => started.resumeAt),
          [null, null],
        );
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a message Claude Code delivers while the file is read is taken as reported: the running query is kept",
    () =>
      Effect.gen(function* () {
        const reads = new HeldReads();
        const played = noting(secondTurn.recording);
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside, {
          readTail: reads.read,
        });
        const replayed = secondTurn.delivered.find((message) => message.type === "user");
        if (replayed === undefined) {
          return assert.fail("The recording sent no message of the user's back.");
        }

        reads.hold();
        const sending = yield* Effect.forkChild(send(client, sessionId, second));
        yield* reads.waiting;
        yield* played.announce({ ...replayed, uuid: outsideAnswer });
        yield* played.announce(commandsNamed("after-the-outside-answer"));
        yield* untilCommandListed(client, sessionId, "after-the-outside-answer");
        reads.release();
        yield* Fiber.join(sending);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a slow read of Claude Code's program and a read of the file that does not end within its limit, together within the Core's: the running query is kept",
    () =>
      Effect.gen(function* () {
        const reads = new HeldReads();
        const played = noting(
          secondTurn.recording,
          {},
          { beforeProgramRead: Effect.sleep("3500 millis") },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside, {
          readTail: reads.read,
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        reads.hold();
        const sending = yield* Effect.forkChild(send(client, sessionId, second));
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));
        yield* Fiber.join(sending);
        reads.release();

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.settingsSet, [{ setModel: "sonnet" }]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a file that gained messages from outside before a change of the Permission Mode: the new query the change takes resumes at the conversation's end",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording, {
          startedWith: (start, query) =>
            query === 1
              ? { ...start, permissionMode: "acceptEdits", resumeSessionAt: null }
              : start,
        });
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ permissionMode, resumeAt }) => ({ permissionMode, resumeAt })),
          [
            { permissionMode: "default", resumeAt: null },
            { permissionMode: "acceptEdits", resumeAt: null },
          ],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect("the Turn after that one runs on the new query and resumes nothing", () =>
    Effect.gen(function* () {
      const [, rename = "", renameAgain = ""] = recordedMessages(slashRename.recording);
      const played = noting(slashRename.recording, secondQueryResumingAt(null));
      const { client, sessionId } = yield* afterTheFirstTurn(slashRename, played, fromOutside);

      yield* sendAndEnd(client, sessionId, rename, 2);
      const whole = yield* sendAndEnd(client, sessionId, renameAgain, 3);

      assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
      assert.deepStrictEqual(
        played.started.map(({ resumeAt }) => resumeAt),
        [null, null],
      );
      assert.deepStrictEqual(played.handedIn.slice(1), [rename, renameAgain]);
      assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "completed"]);
    }),
  );

  it.effect(
    "a file whose chain branches and ends on a note of an interrupt: the new query resumes at the answer on the chain, and the Turn after runs on it",
    () =>
      Effect.gen(function* () {
        const [, rename = "", renameAgain = ""] = recordedMessages(slashRename.recording);
        const onTheChain = randomUUID();
        const turnDuration = randomUUID();
        const played = noting(slashRename.recording, secondQueryResumingAt(onTheChain));
        const { client, sessionId } = yield* afterTheFirstTurn(slashRename, played, [
          answerLine(onTheChain, "A", { parentUuid: slashRename.lastAnswer }),
          answerLine(randomUUID(), "B", { parentUuid: slashRename.lastAnswer }),
          { type: "system", subtype: "turn_duration", uuid: turnDuration, parentUuid: onTheChain },
          userLine(randomUUID(), [{ type: "text", text: "[Request interrupted by user]" }], {
            parentUuid: turnDuration,
          }),
        ]);

        yield* sendAndEnd(client, sessionId, rename, 2);
        const whole = yield* sendAndEnd(client, sessionId, renameAgain, 3);

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ resumeAt }) => resumeAt),
          [null, onTheChain],
        );
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "completed"]);
      }),
  );

  for (const [what, lines] of noMessagesFromOutside) {
    it.effect(`${what} after the process's last message: the running query is kept`, () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording);
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, lines);

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
    );
  }

  for (const [what, halfWritten] of [
    ["half written", JSON.stringify(fromOutside[0]).slice(0, 60)],
    ["whole JSON with no end of line", JSON.stringify(fromOutside[0])],
  ] as const) {
    it.effect(`a file whose last line is ${what} is read without that line`, () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording);
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, [], {
          halfWritten,
        });

        yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
      }),
    );
  }

  for (const between of tailReads.slice(0, 2)) {
    it.effect(
      `the known id lies further back than ${sizeName(between)}: the wider read finds it and decides`,
      () =>
        Effect.gen(function* () {
          const played = noting(secondTurn.recording, secondQueryResumingAt(null));
          const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, [
            padding(between),
            ...fromOutside,
          ]);

          yield* sendAndEnd(client, sessionId, second, 2);

          assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        }),
    );
  }

  it.effect(
    "a file that holds lines from outside and none of the process's: the running query is kept",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn.recording);
        const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, fromOutside, {
          withOwn: false,
        });

        const whole = yield* sendAndEnd(client, sessionId, second, 2);

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a process that reported no message yet, a file that is missing, and one that cannot be read: the running query is kept, and nothing fails",
    () =>
      Effect.gen(function* () {
        const withoutMessages: PlaybackOptions = {
          edit: (lines, query) =>
            query > 0
              ? lines
              : lines.filter(
                  (line) =>
                    !("out" in line) || (line.out.type !== "user" && line.out.type !== "assistant"),
                ),
        };
        const reportedNone = noting(secondTurn.recording, withoutMessages);
        const unreadable = noting(secondTurn.recording);
        const missing = noting(secondTurn.recording);
        const ran: Array<WholeSession> = [];
        const afterNone = yield* afterTheFirstTurn(secondTurn, reportedNone, fromOutside);
        ran.push(yield* sendAndEnd(afterNone.client, afterNone.sessionId, second, 2));
        const notRead = yield* afterTheFirstTurn(secondTurn, unreadable, fromOutside);
        chmodSync(notRead.file, 0o000);
        ran.push(yield* sendAndEnd(notRead.client, notRead.sessionId, second, 2));
        chmodSync(notRead.file, 0o600);
        const gone = yield* afterTheFirstTurn(
          { ...secondTurn, conversationId: "00000000-0000-4000-8000-000000000000" },
          missing,
          fromOutside,
        );
        ran.push(yield* sendAndEnd(gone.client, gone.sessionId, second, 2));

        assert.deepStrictEqual(
          [reportedNone, unreadable, missing].map((played) => played.queries()),
          [
            { started: 1, ended: 0 },
            { started: 1, ended: 0 },
            { started: 1, ended: 0 },
          ],
        );
        assert.deepStrictEqual(ran.map(endsOf), [
          ["completed", "completed"],
          ["completed", "completed"],
          ["completed", "completed"],
        ]);
      }),
  );

  it.effect(
    "a file whose read does not end within the limit: the running query is kept, and a warning is logged",
    () =>
      Effect.gen(function* () {
        const [, rename = "", renameAgain = ""] = recordedMessages(slashRename.recording);
        const reads = new HeldReads();
        const played = noting(slashRename.recording);
        logged.length = 0;
        const { client, sessionId } = yield* afterTheFirstTurn(slashRename, played, [], {
          readTail: reads.read,
        });
        yield* sendAndEnd(client, sessionId, rename, 2);

        reads.hold();
        const sending = yield* Effect.forkChild(send(client, sessionId, renameAgain));
        const whole = yield* playUntil(client, sessionId, turnsEnded(3));
        yield* Fiber.join(sending);
        reads.release();

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "completed"]);
        assert.isTrue(logged.some((line) => line.includes("not read within the limit")));
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "with a Background Task open and a message from outside: the Turn runs on the running query, and a warning is logged",
    () =>
      Effect.gen(function* () {
        const [, meanwhile = ""] = recordedMessages(backgroundCommand.recording);
        const played = noting(backgroundCommand.recording);
        logged.length = 0;
        const { client, sessionId } = yield* afterTheFirstTurn(
          backgroundCommand,
          played,
          fromOutside,
          { whenEnded: (whole: WholeSession) => turnsEnded(1)(whole) && taskOpen(whole) },
        );

        const whole = yield* sendAndEnd(client, sessionId, meanwhile, 2);

        assert.isTrue(taskOpen(whole));
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "meanwhile");
        assert.isTrue(logged.some((line) => line.includes("went on outside DM Bench")));
      }).pipe(Effect.provide(keepingTheLog)),
  );
});

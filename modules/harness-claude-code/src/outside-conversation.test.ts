import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { HostClient } from "@dm-bench/core/client";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Logger, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";

import { tailReads } from "./outside-turns.ts";
import { recordedMessages } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import {
  answerLine,
  appendConversation,
  firstTurnOf,
  foldersOf,
  fromOutside,
  interruptNote,
  noMessagesFromOutside,
  outsideAnswer,
  outsideAnswerWord,
  outsideWord,
  padding,
  sizeName,
  stalledInPlaceOf,
  throwawayClaudeFolder,
  userLine,
  writeConversation,
} from "./test-support/conversation-lines.ts";
import type { FirstTurn, Line } from "./test-support/conversation-lines.ts";
import {
  answersOf,
  connect,
  hostOn,
  noting,
  playUntil,
  send,
  startSession,
  taskOpen,
  throwawayDataFolder,
  turnsEnded,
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
  { halfWritten = "", whenEnded = turnsEnded(1), withOwn = true } = {},
) {
  const [first = ""] = recordedMessages(turn.recording);
  const claudeFolder = yield* throwawayClaudeFolder;
  const client = yield* connect(
    yield* hostOn(yield* throwawayDataFolder, played.sdk, foldersOf(claudeFolder)),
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

  it.effect(
    "an ask again that finds nothing from outside, after one that found the outside answer: the new query resumes where DM Bench saw last",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const read = yield* Deferred.make<void>();
        const written = { file: "", reads: 0 };
        const readsTheProgram: NotingOptions = {
          beforeProgramRead: Effect.suspend(() => {
            written.reads += 1;
            return written.reads === 1
              ? Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(read))
              : Effect.sync(() => chmodSync(written.file, 0o000));
          }),
        };
        const played = noting(
          secondTurn.recording,
          {
            startedWith: (start, query) =>
              query === 1 ? { ...start, model: "sonnet", effort: "low" } : start,
          },
          readsTheProgram,
        );
        const { client, sessionId, file } = yield* afterTheFirstTurn(secondTurn, played, [
          ...fromOutside,
          interruptNote,
        ]);
        written.file = file;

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
        chmodSync(file, 0o600);

        assert.strictEqual(written.reads, 2);
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ resumeAt }) => resumeAt),
          [null, secondTurn.lastAnswer],
        );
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
        const played = noting(slashRename.recording);
        logged.length = 0;
        const { client, sessionId, file } = yield* afterTheFirstTurn(slashRename, played, []);
        yield* sendAndEnd(client, sessionId, rename, 2);

        yield* stalledInPlaceOf(file);
        const sending = yield* Effect.forkChild(send(client, sessionId, renameAgain));
        const whole = yield* playUntil(client, sessionId, turnsEnded(3));
        yield* Fiber.join(sending);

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

import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import type { HostClient } from "@dm-bench/core/client";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Logger } from "effect";
import { chmodSync } from "node:fs";

import { tailReads } from "./outside-turns.ts";
import { recordedMessages } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import {
  answerLine,
  foldersOf,
  fromOutside,
  interruptNote,
  noMessagesFromOutside,
  outsideAnswer,
  outsideWord,
  padding,
  throwawayClaudeFolder,
  userLine,
  writeConversation,
} from "./test-support/conversation-lines.ts";
import type { Line } from "./test-support/conversation-lines.ts";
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

const [smallRead, read] = tailReads;

/** A recording, the id of its conversation and of the answer its first query delivered last. */
interface Played {
  readonly recording: string;
  readonly conversationId: string;
  readonly lastAnswer: string;
}

const secondTurn: Played = {
  recording: "second-turn",
  conversationId: "7a0f6c63-a163-418b-b649-53bf1c2144b2",
  lastAnswer: "743f25b5-aa5b-40ac-a47b-a4a7bebb20b1",
};
const slashRename: Played = {
  recording: "slash-rename",
  conversationId: "ceae931f-8f32-4a26-aed4-fdfab3ceb97c",
  lastAnswer: "d2c353e3-366c-48d5-a466-6a60632db980",
};
const backgroundCommand: Played = {
  recording: "background-command-finished",
  conversationId: "b8a162e9-3651-4e6b-bd99-9a8be908d9b3",
  lastAnswer: "f7be4128-076c-48cf-b10b-8491c5218571",
};

/** The recording's second query as a new one plays it, resuming at `resumeAt`, null for none. */
const secondQueryResumingAt = (resumeAt: string | null): PlaybackOptions => ({
  startedWith: (start, query) => (query === 1 ? { ...start, resumeSessionAt: resumeAt } : start),
});

/**
 * A Session on `played` whose first Turn has ended, with Claude Code's own folder `claudeFolder`;
 * then the conversation's file the process's first message and last answer, and `after`.
 */
const afterTheFirstTurn = Effect.fnUntraced(function* (
  played: Played,
  sdk: ReturnType<typeof noting>,
  after: ReadonlyArray<Line | string>,
  { halfWritten = "", whenEnded = turnsEnded(1) } = {},
) {
  const [first = ""] = recordedMessages(played.recording);
  const claudeFolder = yield* throwawayClaudeFolder;
  const client = yield* connect(
    yield* hostOn(yield* throwawayDataFolder, sdk.sdk, foldersOf(claudeFolder)),
  );
  const sessionId = yield* startSession(client, played.recording);
  yield* untilDeclared(client, sessionId);
  const ownMessage = yield* send(client, sessionId, first);
  yield* playUntil(client, sessionId, whenEnded);
  const file = writeConversation(
    claudeFolder,
    played.conversationId,
    [userLine(ownMessage, first), answerLine(played.lastAnswer, "ok"), ...after],
    { halfWritten },
  );
  return { client, sessionId, file };
});

const sendAndEnd = (client: HostClient, sessionId: SessionId, text: string, turns: number) =>
  Effect.andThen(send(client, sessionId, text), playUntil(client, sessionId, turnsEnded(turns)));

const contentsOf = (whole: WholeSession): ReadonlyArray<string> =>
  whole.items.map((item) => JSON.stringify(item.content));

const messagesOf = (whole: WholeSession): ReadonlyArray<string> =>
  whole.items.flatMap((item) => (item.content._tag === "UserMessage" ? [item.content.text] : []));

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
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.end?.reason),
          ["completed", "completed"],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
        assert.deepStrictEqual(messagesOf(whole), [first, second]);
        assert.isFalse(contentsOf(whole).some((content) => content.includes(outsideWord)));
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
      assert.deepStrictEqual(
        whole.turns.map((turn) => turn.end?.reason),
        ["completed", "completed", "completed"],
      );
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

  it.effect("a file whose last line is half written is read without that line", () =>
    Effect.gen(function* () {
      const played = noting(secondTurn.recording);
      const { client, sessionId } = yield* afterTheFirstTurn(secondTurn, played, [], {
        halfWritten: JSON.stringify(fromOutside[0]).slice(0, 60),
      });

      yield* sendAndEnd(client, sessionId, second, 2);

      assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
    }),
  );

  for (const [what, between] of [
    ["16 KB", smallRead],
    ["2 MB", read],
  ] as const) {
    it.effect(
      `the known id lies further back than ${what}: the wider read finds it and decides`,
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
        const first = yield* afterTheFirstTurn(secondTurn, reportedNone, fromOutside);
        ran.push(yield* sendAndEnd(first.client, first.sessionId, second, 2));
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
        assert.deepStrictEqual(
          ran.map((whole) => whole.turns.map((turn) => turn.end?.reason)),
          [
            ["completed", "completed"],
            ["completed", "completed"],
            ["completed", "completed"],
          ],
        );
      }),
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

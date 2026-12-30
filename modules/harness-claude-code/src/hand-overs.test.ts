/**
 * What the Claude Code Harness Adapter reports of each message it was given, as a Client sees it: a
 * message never read is handed over once more or said not to have been taken, one that may have been
 * read stays an ordinary message (#101).
 */
import type { HostClient } from "@dm-bench/core/client";
import type { SessionId, SessionItemId, WholeSession } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";

import { recordedMessages, replayRecording } from "./recordings.ts";
import type { AgentSdk } from "./host.ts";
import { endingUnread, neverConfirming } from "./test-support/hand-overs.ts";
import type { NoteState } from "./test-support/hand-overs.ts";
import {
  answersOf,
  connect,
  hostOn,
  noting,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
} from "./test-support/next-message.ts";

const plainAnswer = "plain-text-answer";
const intoTurn = "message-into-turn";
const atFinish = "message-at-finish";
const unknownCommand = "slash-unavailable";

const closingOf = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((item) => item.id === id)?.closing;

const endOf = (whole: WholeSession) => whole.turns.at(-1)?.end;

const sessionOn = Effect.fnUntraced(function* (sdk: AgentSdk, recording: string) {
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk));
  return { client, sessionId: yield* startSession(client, recording) };
});

const answerStreams = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "AnswerText" && item.closing === null);

/** Sends the recording's two messages, the second once the first one's answer streams. */
const bothSent = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const [first = "", second = ""] = recordedMessages(atFinish);
  yield* send(client, sessionId, first);
  yield* playUntil(client, sessionId, answerStreams);
  return yield* send(client, sessionId, second);
});

describe("a Turn's first message on a new stream", () => {
  for (const [how, words] of [
    ["ended", undefined],
    ["failed", "Claude Code broke."],
  ] as const) {
    it.effect(
      `whose process ${how} before it read the message is answered once, by a new process`,
      () =>
        Effect.gen(function* () {
          const ends = yield* Deferred.make<void>();
          const played = noting(plainAnswer);
          const unread = endingUnread(played.sdk, {
            ends,
            ...(words === undefined ? null : { words }),
          });
          const { client, sessionId } = yield* sessionOn(unread.sdk, plainAnswer);
          const [text = ""] = recordedMessages(plainAnswer);

          const sent = yield* send(client, sessionId, text);
          yield* Deferred.succeed(ends, undefined);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(unread.started.queries, 2);
          assert.deepStrictEqual(played.handedIn, [text]);
          assert.strictEqual(endOf(whole)?.reason, "completed");
          assert.strictEqual(closingOf(whole, sent), "completed");
        }),
    );
  }

  it.effect("goes to the new process with the messages sent into its Turn, also never read", () =>
    Effect.gen(function* () {
      const ends = yield* Deferred.make<void>();
      const played = noting(intoTurn);
      const unread = endingUnread(played.sdk, { ends });
      const { client, sessionId } = yield* sessionOn(unread.sdk, intoTurn);
      const [first = "", second = ""] = recordedMessages(intoTurn);
      const ids = [yield* send(client, sessionId, first), yield* send(client, sessionId, second)];

      yield* Deferred.succeed(ends, undefined);
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(unread.started.queries, 2);
      assert.deepStrictEqual(played.handedIn, [first, second]);
      assert.strictEqual(endOf(whole)?.reason, "completed");
      assert.deepStrictEqual(
        ids.map((id) => closingOf(whole, id)),
        ["completed", "completed"],
      );
      assert.strictEqual(answersOf(whole).at(-1), "first\nsecond");
    }),
  );

  it.effect("that no process reads fails its Turn in Claude Code's words", () =>
    Effect.gen(function* () {
      const ends = yield* Deferred.make<void>();
      yield* Deferred.succeed(ends, undefined);
      const words = "Claude Code broke.";
      const unread = endingUnread(replayRecording(plainAnswer), { ends, words, queries: 3 });
      const { client, sessionId } = yield* sessionOn(unread.sdk, plainAnswer);

      const sent = yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(unread.started.queries, 2);
      assert.strictEqual(endOf(whole)?.reason, "failed");
      assert.strictEqual(endOf(whole)?.message, words);
      assert.strictEqual(closingOf(whole, sent), "cancelled");
    }),
  );

  it.effect("that Claude Code names in its result alone is confirmed by it", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* sessionOn(
        replayRecording(unknownCommand),
        unknownCommand,
      );

      const sent = yield* send(client, sessionId, recordedMessages(unknownCommand)[0] ?? "");
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(closingOf(whole, sent), "completed");
    }),
  );

  for (const state of ["cancelled", "discarded", "refused"] as const) {
    it.effect(`that Claude Code notes ${state} before it started goes to a new process, once`, () =>
      Effect.gen(function* () {
        const dropping = replayRecording(plainAnswer, {
          edit: (lines) => neverConfirming(lines, 0, ["queued", state]),
        });
        const played = noting(plainAnswer);
        const queries = { started: 0 };
        const sdk: AgentSdk = {
          ...played.sdk,
          query: (params) => {
            queries.started += 1;
            return queries.started === 1 ? dropping.query(params) : played.sdk.query(params);
          },
        };
        const { client, sessionId } = yield* sessionOn(sdk, plainAnswer);

        const sent = yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.strictEqual(queries.started, 2);
        assert.strictEqual(played.handedIn.length, 1);
        assert.deepStrictEqual(dropping.queries(), { started: 1, ended: 1 });
        assert.strictEqual(endOf(whole)?.reason, "completed");
        assert.strictEqual(closingOf(whole, sent), "completed");
      }),
    );
  }

  for (const notes of [
    [],
    ["queued"],
    ["completed"],
    ["queued", "started", "cancelled"],
    ["queued", "started", "discarded"],
    ["queued", "started", "refused"],
  ] satisfies ReadonlyArray<ReadonlyArray<NoteState>>) {
    const noted = notes.length === 0 ? "nothing" : `${notes.join(", then ")} alone`;
    it.effect(
      `of which Claude Code notes ${noted} before its process ends is handed to no other`,
      () =>
        Effect.gen(function* () {
          const played = noting(plainAnswer, {
            edit: (lines) => neverConfirming(lines, 0, notes),
            endsAtItsEnd: true,
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, plainAnswer);

          const sent = yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.deepStrictEqual(played.queries(), { started: 1, ended: 1 });
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(closingOf(whole, sent), "cancelled");
        }),
    );
  }
});

describe("a message sent into a running Turn", () => {
  for (const state of ["cancelled", "discarded", "refused"] as const) {
    it.effect(
      `that Claude Code notes ${state} before it started was not taken, and holds the Turn's end up no longer`,
      () =>
        Effect.gen(function* () {
          const played = noting(atFinish, {
            edit: (lines) => neverConfirming(lines, 1, ["queued", state]),
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, atFinish);

          const further = yield* bothSent(client, sessionId);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.strictEqual(endOf(whole)?.reason, "completed");
          assert.strictEqual(closingOf(whole, further), "interrupted");
          assert.strictEqual(played.handedIn.length, 2);
        }),
    );
  }

  for (const notes of [
    ["queued"],
    ["completed"],
    ["queued", "started", "discarded"],
  ] satisfies ReadonlyArray<ReadonlyArray<NoteState>>) {
    it.effect(
      `of which Claude Code notes ${notes.join(", then ")} alone stays in doubt, as an ordinary message`,
      () =>
        Effect.gen(function* () {
          const played = noting(atFinish, {
            edit: (lines) => neverConfirming(lines, 1, notes),
            endsAtItsEnd: true,
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, atFinish);

          const further = yield* bothSent(client, sessionId);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(endOf(whole)?.reason, "completed");
          assert.strictEqual(closingOf(whole, further), "cancelled");
          assert.strictEqual(played.queries().started, 1);
        }),
    );
  }
});

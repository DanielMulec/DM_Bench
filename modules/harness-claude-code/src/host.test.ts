/**
 * The Claude Code Harness Adapter behind the Host's connection: a real Host on a throwaway
 * Data Folder, asked as a Client asks, with a recording of the real Claude Code played where
 * the Agent SDK would deliver its messages. Time passes on the test clock only.
 */
import { connectToHost, followSession } from "@dm-bench/core/client";
import type { HeldRecord, HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId, UserMessage } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { claudeCodeAdapter, harnessName } from "./host.ts";
import { readRecording, replayRecording } from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const recording = "plain-text-answer";
const folder = "/Users/someone/code/app";

// What the recording holds: the message handed in, and of what Claude Code delivered its
// conversation, the answer's final text and Claude Code's own id of that text.
const recorded = (() => {
  const entries = readRecording(recording);
  const handedIn = entries.flatMap((entry) => ("in" in entry ? [entry.in.message.content] : []));
  const delivered = entries.flatMap((entry) => ("out" in entry ? [entry.out] : []));
  const conversation = delivered.flatMap((message) =>
    message.type === "system" && message.subtype === "init" ? [message.session_id] : [],
  )[0];
  const answers = delivered.flatMap((message) =>
    message.type === "assistant"
      ? message.message.content.flatMap((block) =>
          block.type === "text" ? [{ text: block.text, rawId: message.uuid }] : [],
        )
      : [],
  );
  const message = handedIn[0];
  return {
    message: typeof message === "string" ? message : "",
    conversation,
    answer: answers[0]?.text,
    answerRawId: answers[0]?.rawId,
  };
})();

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-claude-code-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string) =>
  startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk: replayRecording(recording) })],
  });

const connect = (host: RunningHost) => connectToHost({ url: host.url, access });

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

// The number of the Session's newest saved change, as the Host has it now.
const newestNumber = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? numberOf(head.value) : -1)),
  );

/** A Client that follows a Session and is asked for what it received up to a number. */
const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const upTo = (number: number) =>
    Effect.gen(function* () {
      while (updates.length === 0 || numberOf(updates.at(-1) ?? updates[0]!) < number) {
        updates.push(yield* Queue.take(received));
      }
      return [...updates];
    });
  return { upTo };
});

const ended = (changes: ReadonlyArray<SessionUpdate>) =>
  changes.some((update) => update.turns.some((turn) => turn.end !== null));

interface Step {
  /** The test clock's time after the step, in milliseconds since the message was sent. */
  readonly at: number;
  readonly changes: ReadonlyArray<SessionUpdate>;
}

/**
 * Moves the clock in steps of `step` until the Turn has ended, and after each step takes
 * what the follower received of the changes the Host saved in it.
 */
const playToTheEnd = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  follower: { readonly upTo: (number: number) => Effect.Effect<ReadonlyArray<SessionUpdate>> },
  options: {
    readonly step?: Duration.Input;
    readonly until?: (steps: ReadonlyArray<Step>) => boolean;
  } = {},
) {
  const started = yield* Clock.currentTimeMillis;
  const steps: Array<Step> = [];
  let seen = (yield* follower.upTo(yield* newestNumber(client, sessionId))).length;
  while (!steps.some((step) => ended(step.changes)) && !(options.until?.(steps) ?? false)) {
    yield* TestClock.adjust(options.step ?? "100 millis");
    const received = yield* follower.upTo(yield* newestNumber(client, sessionId));
    steps.push({ at: (yield* Clock.currentTimeMillis) - started, changes: received.slice(seen) });
    seen = received.length;
  }
  return steps;
});

const startSession = (client: HostClient) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    return (yield* client.StartSession({ projectId: project.id })).id;
  });

const send = (client: HostClient, sessionId: SessionId) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text: recorded.message });
    return itemId;
  });

/** Plays the recording through a message in a new Session; the Session as saved at the end. */
const playedSession = Effect.fnUntraced(function* (client: HostClient) {
  const sessionId = yield* startSession(client);
  const follower = yield* follow(client, sessionId);
  const itemId = yield* send(client, sessionId);
  const steps = yield* playToTheEnd(client, sessionId, follower);
  const whole = yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
  return { sessionId, itemId, steps, whole: whole._tag === "Some" ? whole.value : undefined };
});

const textOf = (item: SessionItem | undefined): string | undefined =>
  item?.content._tag === "AnswerText" ? item.content.text : undefined;

const answersIn = (update: SessionUpdate) =>
  update.items.filter((item) => item.content._tag === "AnswerText");

const streamingAnswer = (steps: ReadonlyArray<Step>) =>
  steps.some((step) =>
    step.changes.some((change) => answersIn(change).some((item) => item.closing === null)),
  );

describe("the Claude Code Harness Adapter", () => {
  it.effect("tells the Client the Harness's name as the adapter gives it", () =>
    Effect.gen(function* () {
      const client = yield* connect(yield* hostOn(yield* throwawayDataFolder));

      const described = yield* client.DescribeHost();

      assert.strictEqual(described.harness?.name, harnessName);
    }),
  );

  it.effect(
    "saves the user's message under the id its Client made, and Claude Code's copy lands on it",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder));

        const { itemId, whole } = yield* playedSession(client);

        const messages = whole?.items.filter((item) => item.content._tag === "UserMessage") ?? [];
        assert.strictEqual(messages.length, 1);
        assert.strictEqual(messages[0]?.id, itemId);
        assert.strictEqual(messages[0]?.rawId, itemId);
        assert.strictEqual(messages[0]?.closing, "completed");
        assert.strictEqual(messages[0]?.turnId, whole?.turns[0]?.id);
        assert.deepStrictEqual(
          messages[0]?.content,
          new UserMessage({ text: recorded.message, sentBy: "window" }),
        );
      }),
  );

  it.effect(
    "sends the answer's text only as saved changes, in the steps of the timer and once more when it closes",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder));

        const { steps } = yield* playedSession(client);

        const texts = steps.flatMap((step) =>
          step.changes.flatMap((change) =>
            answersIn(change).map((item) => ({
              at: step.at,
              text: textOf(item),
              closing: item.closing,
            })),
          ),
        );
        const streaming = texts.filter((entry) => entry.closing === null);
        const closed = texts.filter((entry) => entry.closing !== null);
        // The ticket's timer: every 400 milliseconds in which the text changed.
        const interval = 400;
        assert.isAtLeast(streaming.length, 2);
        for (const entry of streaming) {
          assert.strictEqual(entry.at % interval, 0, `text saved at ${entry.at} ms`);
        }
        for (const [index, entry] of streaming.entries()) {
          const before = index === 0 ? "" : (streaming[index - 1]?.text ?? "");
          assert.isTrue(entry.text?.startsWith(before) && entry.text !== before, "the text grows");
          assert.isTrue(recorded.answer?.startsWith(entry.text ?? "-"), "a part of the answer");
        }
        assert.deepStrictEqual(
          closed.map((entry) => [entry.text, entry.closing]),
          [[recorded.answer, "completed"]],
        );
      }),
  );

  it.effect(
    "numbers each saved change one more than the change before it within its Session, also while two Sessions change at once",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder));
        const sessions = [yield* startSession(client), yield* startSession(client)];
        const followers = yield* Effect.forEach(sessions, (sessionId) => follow(client, sessionId));
        yield* Effect.forEach(sessions, (sessionId) => send(client, sessionId));

        const received = yield* Effect.gen(function* () {
          for (;;) {
            yield* TestClock.adjust("100 millis");
            const updates = yield* Effect.forEach(sessions, (sessionId, index) =>
              Effect.flatMap(newestNumber(client, sessionId), (number) =>
                followers[index]!.upTo(number),
              ),
            );
            if (updates.every(ended)) {
              return updates;
            }
          }
        });

        for (const updates of received) {
          const numbers = updates.map(numberOf);
          assert.strictEqual(updates[0]?._tag, "WholeSession");
          assert.isAtLeast(numbers.length, 5);
          assert.deepStrictEqual(
            numbers,
            numbers.map((_, index) => (numbers[0] ?? 0) + index),
          );
        }
      }),
  );

  it.effect(
    "computes the same ids when the recording plays again, and records each item's raw id, Turn and closing, and the Turn's Harness Conversation",
    () =>
      Effect.gen(function* () {
        const first = yield* playedSession(
          yield* connect(yield* hostOn(yield* throwawayDataFolder)),
        );
        const again = yield* playedSession(
          yield* connect(yield* hostOn(yield* throwawayDataFolder)),
        );

        const answerOf = (played: typeof first) =>
          played.whole?.items.find((item) => item.content._tag === "AnswerText");
        const answer = answerOf(first);
        const turn = first.whole?.turns[0];
        assert.isDefined(answer);
        assert.strictEqual(answerOf(again)?.id, answer?.id);
        assert.notStrictEqual(again.itemId, first.itemId);
        assert.strictEqual(answer?.rawId, recorded.answerRawId);
        assert.notStrictEqual(answer?.rawId, answer?.id);
        assert.strictEqual(answer?.turnId, turn?.id);
        assert.strictEqual(answer?.closing, "completed");
        assert.deepStrictEqual(
          {
            harness: turn?.conversation.harness,
            conversationId: turn?.conversation.conversationId,
          },
          { harness: "claude-code", conversationId: recorded.conversation },
        );
        assert.strictEqual(turn?.end?.reason, "completed");
        // What Claude Code reports that has no kind of Session Item, such as its thinking, is
        // passed over.
        assert.deepStrictEqual(
          first.whole?.items.map((item) => item.content._tag),
          ["UserMessage", "AnswerText"],
        );
      }),
  );

  it.effect(
    "opens a Session in the middle of an answer: the answer so far, then the later changes, with no item twice and none missing",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder));
        const sessionId = yield* startSession(client);
        const follower = yield* follow(client, sessionId);
        yield* send(client, sessionId);
        yield* playToTheEnd(client, sessionId, follower, { until: streamingAnswer });

        const midway = yield* Queue.unbounded<HeldRecord>();
        yield* followSession(client.OpenSession({ sessionId })).pipe(
          Stream.runForEach((held) => Queue.offer(midway, held)),
          Effect.forkScoped,
        );
        const opened = yield* Queue.take(midway);
        yield* playToTheEnd(client, sessionId, follower);
        const whole = yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
        const wholeNumber = whole._tag === "Some" ? numberOf(whole.value) : -1;
        let held = opened;
        while (held.newestChange < wholeNumber) {
          held = yield* Queue.take(midway);
        }

        const openedAnswer = opened.items.find((item) => item.content._tag === "AnswerText");
        assert.strictEqual(openedAnswer?.closing, null);
        assert.isTrue(recorded.answer?.startsWith(textOf(openedAnswer) ?? "-"));
        assert.notStrictEqual(textOf(openedAnswer), recorded.answer);
        assert.deepStrictEqual(held.items, whole._tag === "Some" ? whole.value.items : []);
        assert.deepStrictEqual(held.turns, whole._tag === "Some" ? whole.value.turns : []);
        assert.strictEqual(new Set(held.items.map((item) => item.id)).size, held.items.length);
      }),
  );

  it.effect("shows the Session as it was after the Host was stopped and started again", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const before = yield* Effect.scoped(
        Effect.flatMap(hostOn(dataFolder), (host) => Effect.flatMap(connect(host), playedSession)),
      );

      const client = yield* connect(yield* hostOn(dataFolder));
      const after = yield* client.OpenSession({ sessionId: before.sessionId }).pipe(Stream.runHead);

      assert.isDefined(before.whole);
      assert.deepStrictEqual(after._tag === "Some" ? after.value : undefined, before.whole);
    }),
  );
});

/**
 * What the Claude Code Harness Adapter reports of each message it was given, as a Client sees it: a
 * message never read is handed over once more or goes back to the queue, one that may have been read
 * stays an ordinary message (#101, #103).
 */
import type { HostClient } from "@dm-bench/core/client";
import type { HarnessReport, HostModule } from "@dm-bench/core/host";
import { ClientRequestId, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { servedRequests } from "@dm-bench/core/test-requests";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { AgentSdkFailed, ClaudeMissing } from "./agent-sdk.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";
import type { AgentSdk } from "./host.ts";
import type { Played } from "./replay/recorded.ts";
import { adapterWithoutTrust, withAdapter } from "./test-support/adapters.ts";
import {
  beginningTwoTurnsOfItsOwn,
  endingOnTheNextMessage,
  endingUnread,
  neverConfirming,
  noteOf,
  notStarting,
  readingOneMessage,
  resultThat,
  wordsOfAFailedResult,
} from "./test-support/hand-overs.ts";
import type { NoteState } from "./test-support/hand-overs.ts";
import {
  answersOf,
  commandsNamed,
  connect,
  firstResultOf,
  hostOn,
  noting,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
  untilCommandListed,
  untilStill,
} from "./test-support/next-message.ts";

const plainAnswer = "plain-text-answer";
const intoTurn = "message-into-turn";
const atFinish = "message-at-finish";
const unknownCommand = "slash-unavailable";

const closingOf = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((item) => item.id === id)?.closing;

const endOf = (whole: WholeSession) => whole.turns.at(-1)?.end;

const sessionOn = Effect.fnUntraced(function* (
  sdk: AgentSdk,
  recording: string,
  change?: (module: HostModule) => HostModule,
) {
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk, {}, change));
  return { client, sessionId: yield* startSession(client, recording) };
});

/** Claude Code's word that the conversation it was to resume is gone (`conversation-gone.jsonl`). */
const goneConversation = readRecording("conversation-gone").flatMap((entry) =>
  "out" in entry && "startup_failure_reason" in entry.out ? [entry.out] : [],
);

/** The first `init` of a recording, with which Claude Code begins a turn. */
const initOf = (recording: string) =>
  readRecording(recording)
    .flatMap((entry) => ("out" in entry ? [entry.out] : []))
    .find((message) => message.type === "system" && message.subtype === "init") ??
  assert.fail("The recording holds no start.");

/** Claude Code that delivers a result once it is interrupted, beside what `sdk` delivers. */
const endingItsTurnOnceInterrupted = (sdk: AgentSdk): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => {
      const interrupted = Deferred.makeUnsafe<void>();
      const result = Effect.as(Deferred.await(interrupted), firstResultOf(plainAnswer));
      return {
        ...running,
        messages: Stream.merge(running.messages, Stream.fromEffect(result), {
          haltStrategy: "left",
        }),
        interrupt: Effect.andThen(running.interrupt, Deferred.succeed(interrupted, undefined)),
      };
    }),
});

const secondMessageAfterTheFirstResult = (lines: ReadonlyArray<Played>): ReadonlyArray<Played> => {
  const second = lines.filter((line) => "in" in line)[1];
  const result = lines.findIndex((line) => "out" in line && line.out.type === "result");
  return second === undefined
    ? lines
    : [
        ...lines.slice(0, result + 1).filter((line) => line !== second),
        second,
        ...lines.slice(result + 1),
      ];
};

const answerStreams = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "AnswerText" && item.closing === null);

const notingTheEnds = () => {
  const ends = new Array<string>();
  const over = Deferred.makeUnsafe<void>();
  const change = (module: HostModule): HostModule =>
    withAdapter(module, (adapter) => ({
      ...adapter,
      runTurn: (start, inputs) => {
        const stream = adapter.runTurn(start, inputs);
        const reports = stream.reports.pipe(
          Stream.tap((report) =>
            Effect.sync(() => {
              if (report._tag === "TurnEnded") {
                ends.push(report.reason);
              }
            }),
          ),
          Stream.concat(Stream.fromEffectDrain(Deferred.succeed(over, undefined))),
        );
        return { ...stream, reports };
      },
    }));
  return { change, ends, reportedAll: () => Deferred.isDoneUnsafe(over) };
};

/** The Harness Adapter that goes on reporting, however long the Host takes for a report. */
const reportingAhead = (module: HostModule): HostModule =>
  withAdapter(module, (adapter) => ({
    ...adapter,
    runTurn: (start, inputs) => {
      const stream = adapter.runTurn(start, inputs);
      return { ...stream, reports: Stream.buffer(stream.reports, { capacity: "unbounded" }) };
    },
  }));

type TurnEnded = Extract<HarnessReport, { readonly _tag: "TurnEnded" }>;

/**
 * The Harness Adapter with each end of a Turn that it `holds` held on its way to the Host: `endHeld`
 * tells whether one is there, `sentInto` is done once a message sent into a Turn came to the adapter,
 * and it goes on at `goOn`.
 */
const holdingTheEnd = (holds: (end: TurnEnded) => boolean = () => true) => {
  const [endHeld, sentInto, goOn] = [
    Deferred.makeUnsafe<void>(),
    Deferred.makeUnsafe<void>(),
    Deferred.makeUnsafe<void>(),
  ];
  const change = (module: HostModule): HostModule =>
    withAdapter(module, (adapter) => ({
      ...adapter,
      runTurn: (start, inputs) => {
        const stream = adapter.runTurn(
          start,
          Stream.tap(inputs, (input) =>
            input._tag === "SendMessage" ? Deferred.succeed(sentInto, undefined) : Effect.void,
          ),
        );
        const reports = Stream.tap(stream.reports, (report) =>
          report._tag === "TurnEnded" && holds(report)
            ? Effect.andThen(Deferred.succeed(endHeld, undefined), Deferred.await(goOn))
            : Effect.void,
        );
        return { ...stream, reports };
      },
    }));
  return {
    change,
    endHeld: () => Deferred.isDoneUnsafe(endHeld),
    sentInto: Deferred.await(sentInto),
    goOn: Deferred.succeed(goOn, undefined),
  };
};

/** A Session on `sdk` in a Host whose answers can be held. */
const servedSessionOn = Effect.fnUntraced(function* (
  sdk: AgentSdk,
  change: (module: HostModule) => HostModule,
) {
  const served = yield* servedRequests(
    adapterWithoutTrust(sdk, change),
    yield* throwawayDataFolder,
  );
  const sessionId = yield* served.session;
  const messageOf = (text: string) => ({
    sessionId,
    itemId: SessionItemId.make(randomUUID()),
    text,
  });
  const { permissionMode, plan } = recordedSettings(plainAnswer);
  yield* served.ask(0, "0", "ChangeSessionSettings", {
    requestId: ClientRequestId.make(randomUUID()),
    sessionId,
    permissionMode,
    plan,
  });
  const until = Effect.fnUntraced(function* (done: (whole: WholeSession) => boolean) {
    for (let step = 0; step <= 600; step += 1) {
      const whole = yield* served.whole(sessionId);
      if (done(whole)) {
        return whole;
      }
      yield* TestClock.adjust("100 millis");
    }
    return assert.fail("The Session did not come to the state awaited.");
  });
  return { messageOf, served, sessionId, until };
});

/**
 * A Turn whose message went to `sdk`, with a further one saved into it whose answer is held on its way
 * out, and with the Turn's end held on its way to the Host, as `held` tells.
 */
const answerHeldIntoTheFailedTurn = Effect.fnUntraced(function* (
  sdk: AgentSdk,
  untilItEnds: Effect.Effect<unknown>,
) {
  const held = holdingTheEnd();
  const session = yield* servedSessionOn(sdk, held.change);
  const { messageOf, served, until } = session;
  const further = messageOf("And this.");
  const answer = served.holdAnswer("2");
  yield* served.send(0, "1", messageOf("First."));
  yield* served.send(0, "2", further);
  yield* answer.reached;
  yield* untilItEnds;
  yield* until(held.endHeld);
  return { ...session, answer, further, held };
});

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

  for (const [how, words] of [
    ["ended", undefined],
    ["failed", "Claude Code broke."],
  ] as const) {
    it.effect(
      `whose process gave a failed result and ${how}, all before it read the message, goes to the new process with the one sent into its Turn`,
      () =>
        Effect.gen(function* () {
          const ends = yield* Deferred.make<void>();
          const played = noting(intoTurn);
          const unread = endingUnread(played.sdk, {
            ends,
            says: [resultThat("failed"), commandsNamed("said-after-it")],
            ...(words === undefined ? null : { words }),
          });
          const { client, sessionId } = yield* sessionOn(unread.sdk, intoTurn);
          const [first = "", second = ""] = recordedMessages(intoTurn);
          const sentFirst = yield* send(client, sessionId, first);
          yield* untilCommandListed(client, sessionId, "said-after-it");
          const ids = [sentFirst, yield* send(client, sessionId, second)];

          yield* Deferred.succeed(ends, undefined);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(unread.started.queries, 2);
          assert.deepStrictEqual(played.handedIn, [first, second]);
          assert.strictEqual(endOf(whole)?.reason, "completed");
          assert.deepStrictEqual(
            ids.map((id) => closingOf(whole, id)),
            ["completed", "completed"],
          );
        }),
    );

    it.effect(
      `that no process reads, each of which gave a failed result and ${how}, fails its Turn in that result's words`,
      () =>
        Effect.gen(function* () {
          const ends = yield* Deferred.make<void>();
          yield* Deferred.succeed(ends, undefined);
          const unread = endingUnread(replayRecording(plainAnswer), {
            ends,
            queries: 3,
            says: [resultThat("failed")],
            ...(words === undefined ? null : { words }),
          });
          const { client, sessionId } = yield* sessionOn(unread.sdk, plainAnswer);

          yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(unread.started.queries, 2);
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(endOf(whole)?.message, wordsOfAFailedResult);
        }),
    );
  }

  it.effect(
    "whose process says before it read the message that the conversation is gone fails its Turn at once",
    () =>
      Effect.gen(function* () {
        const unread = endingUnread(replayRecording(plainAnswer), {
          ends: yield* Deferred.make<void>(),
          says: goneConversation.slice(0, 1),
        });
        const { client, sessionId } = yield* sessionOn(unread.sdk, plainAnswer);

        yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
        const whole = yield* untilStill(client, sessionId, turnsEnded(1));

        assert.strictEqual(endOf(whole)?.stopReason?._tag, "ConversationGone");
        assert.strictEqual(unread.started.queries, 1);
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
    it.effect(
      `that Claude Code notes ${state} before it started fails its Turn, and is handed to no other process`,
      () =>
        Effect.gen(function* () {
          const played = noting(plainAnswer, {
            edit: (lines) => neverConfirming(lines, 0, ["queued", state]),
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, plainAnswer);

          const sent = yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(played.queries().started, 1);
          assert.strictEqual(played.handedIn.length, 1);
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(closingOf(whole, sent), "cancelled");
        }),
    );
  }

  it.effect(
    "that Claude Code drops takes back the one sent into its Turn that Claude Code had not read, which was not taken",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
        ]);
        const { client, sessionId } = yield* sessionOn(dropping.sdk, plainAnswer);
        yield* send(client, sessionId, "First.");
        const further = yield* send(client, sessionId, "And this.");
        yield* untilStill(client, sessionId, () => dropping.read.length === 1);

        yield* dropping.goesOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));
        yield* TestClock.adjust("1 minute");

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.strictEqual(closingOf(whole, further), "interrupted");
        assert.deepStrictEqual(dropping.read, ["First."]);
      }),
  );

  it.effect(
    "that Claude Code drops leaves one that comes to the Harness Adapter before the Turn's end is saved not taken either, and the next Turn is open to one again",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
        ]);
        const held = holdingTheEnd();
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, dropping.sdk, {}, held.change),
        );
        const sessionId = yield* startSession(client, plainAnswer);
        yield* send(client, sessionId, "First.");
        yield* dropping.goesOn;
        yield* playUntil(client, sessionId, held.endHeld);

        const further = yield* send(client, sessionId, "And this.");
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* playUntil(
          client,
          sessionId,
          (found) => closingOf(found, further) === "interrupted",
        );
        yield* send(client, sessionId, "Next.");
        yield* playUntil(client, sessionId, () => dropping.read.length === 2);
        yield* send(client, sessionId, "And into it.");
        yield* playUntil(client, sessionId, () => dropping.read.length === 3);
        yield* client.StopTurn({ sessionId });
        yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.deepStrictEqual(dropping.read, ["First.", "Next.", "And into it."]);
      }),
  );

  it.effect(
    "that Claude Code drops leaves one not taken either whose answer comes only once Claude Code began a Turn of its own, before the first Turn's end is saved, and a message into that later Turn is Claude Code's",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
          initOf(plainAnswer),
        ]);
        const { answer, further, held, messageOf, served, sessionId, until } =
          yield* answerHeldIntoTheFailedTurn(dropping.sdk, dropping.goesOn);
        yield* dropping.saidAll;

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");
        yield* until(({ turns }) => turns.length === 2);
        const into = messageOf("Into its own.");
        yield* served.send(0, "3", into);
        yield* until(() => dropping.read.length === 2);
        yield* served.ask(0, "4", "StopTurn", {
          requestId: ClientRequestId.make(randomUUID()),
          sessionId,
        });
        yield* until(turnsEnded(2));

        assert.strictEqual(whole.turns[0]?.end?.reason, "failed");
        assert.deepStrictEqual(dropping.read, ["First.", "Into its own."]);
      }),
  );

  it.effect(
    "whose process says before it read the message that the conversation is gone leaves one not taken either whose answer comes before the Turn's end is saved",
    () =>
      Effect.gen(function* () {
        const unread = endingUnread(replayRecording(plainAnswer), {
          ends: yield* Deferred.make<void>(),
          says: goneConversation.slice(0, 1),
        });
        const { answer, further, held, until } = yield* answerHeldIntoTheFailedTurn(
          unread.sdk,
          Effect.void,
        );

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");

        assert.strictEqual(endOf(whole)?.stopReason?._tag, "ConversationGone");
        assert.strictEqual(unread.started.queries, 1);
      }),
  );

  it.effect("whose process could not be started is answered once, by a new process", () =>
    Effect.gen(function* () {
      const failure = new AgentSdkFailed({ message: "spawn EAGAIN" });
      const played = noting(plainAnswer);
      const starting = notStarting(played.sdk, failure, 1);
      const { client, sessionId } = yield* sessionOn(starting.sdk, plainAnswer);
      const [text = ""] = recordedMessages(plainAnswer);

      const sent = yield* send(client, sessionId, text);
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(starting.asked.queries, 2);
      assert.deepStrictEqual(played.handedIn, [text]);
      assert.strictEqual(endOf(whole)?.reason, "completed");
      assert.strictEqual(closingOf(whole, sent), "completed");
    }),
  );

  it.effect("fails its Turn at once where Claude Code is missing, which no other start mends", () =>
    Effect.gen(function* () {
      const failure = new ClaudeMissing({ searched: [], searchedAt: null });
      const played = noting(plainAnswer);
      const missing = notStarting(played.sdk, failure, Infinity);
      const { client, sessionId } = yield* sessionOn(missing.sdk, plainAnswer);

      yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(endOf(whole)?.reason, "failed");
      assert.strictEqual(endOf(whole)?.stopReason?._tag, "HarnessMissing");
      // One Turn's start looks for Claude Code a second time, once the environment was read again.
      assert.strictEqual(missing.asked.queries, 2);
      assert.deepStrictEqual(played.handedIn, []);
    }),
  );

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

describe("a message that starts a Turn on an open stream", () => {
  for (const [how, words, inTheWords] of [
    ["broke on", "Claude Code broke.", "it broke with"],
    ["ended without failing", undefined, "of that result"],
  ] as const) {
    it.effect(
      `that Claude Code read after a failed result tied to nothing, and ${how} with no word of it, fails its Turn in the words ${inTheWords}`,
      () =>
        Effect.gen(function* () {
          const ending = endingOnTheNextMessage(
            replayRecording(plainAnswer),
            "said-after-it",
            words,
          );
          const { change, ends, reportedAll } = notingTheEnds();
          const { client, sessionId } = yield* sessionOn(ending.sdk, plainAnswer, change);
          yield* send(client, sessionId, "First.");
          yield* playUntil(client, sessionId, turnsEnded(1));
          const sent = yield* send(client, sessionId, "Next.");
          yield* playUntil(client, sessionId, (found) => found.turns.length === 2);

          yield* ending.fails;
          yield* untilCommandListed(client, sessionId, "said-after-it");
          const beforeItsRead = [...ending.read];
          yield* ending.readsOn;
          yield* playUntil(client, sessionId, reportedAll);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(beforeItsRead, ["First."]);
          assert.deepStrictEqual(ending.read, ["First.", "Next."]);
          assert.deepStrictEqual(ends, ["completed", "failed"]);
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(endOf(whole)?.message, words ?? wordsOfAFailedResult);
          assert.strictEqual(closingOf(whole, sent), "cancelled");
        }),
    );
  }
});

describe("a message sent into a running Turn", () => {
  it.effect(
    "that Claude Code began by itself, and that failed before the message's answer was out, was not taken, though Claude Code began another by itself, which takes one of its own",
    () =>
      Effect.gen(function* () {
        const beginning = beginningTwoTurnsOfItsOwn(
          replayRecording(plainAnswer),
          initOf(plainAnswer),
        );
        const held = holdingTheEnd(({ reason }) => reason === "failed");
        const { messageOf, served, sessionId, until } = yield* servedSessionOn(
          beginning.sdk,
          (module) => held.change(reportingAhead(module)),
        );
        const further = messageOf("And this.");
        const answer = served.holdAnswer("2");
        yield* served.send(0, "1", messageOf("First."));
        yield* until(({ turns }) => turns.length === 2);
        yield* served.send(0, "2", further);
        yield* answer.reached;
        yield* beginning.fails;
        yield* until(held.endHeld);
        yield* beginning.begunAgain;

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");
        yield* until(({ turns }) => turns.length === 3);
        yield* served.send(0, "3", messageOf("Into the other."));
        yield* until(() => beginning.read.length === 2);
        yield* served.ask(0, "4", "StopTurn", {
          requestId: ClientRequestId.make(randomUUID()),
          sessionId,
        });
        const after = yield* until(turnsEnded(3));

        assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
        assert.deepStrictEqual(
          after.turns.map(({ harnessStarted }) => harnessStarted !== null),
          [false, true, true],
        );
        assert.deepStrictEqual(beginning.read, ["First.", "Into the other."]);
      }),
  );

  it.effect(
    "that comes to the Harness Adapter just after Claude Code completed its work is still handed to Claude Code",
    () =>
      Effect.gen(function* () {
        const [first = "", second = ""] = recordedMessages(atFinish);
        const played = noting(atFinish, { edit: secondMessageAfterTheFirstResult });
        const held = holdingTheEnd();
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, played.sdk, {}, held.change),
        );
        const sessionId = yield* startSession(client, atFinish);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, held.endHeld);

        const further = yield* send(client, sessionId, second);
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.deepStrictEqual(played.handedIn, [first, second]);
        assert.strictEqual(endOf(whole)?.reason, "completed");
        assert.strictEqual(closingOf(whole, further), "completed");
      }),
  );

  it.effect(
    "that Claude Code had not read when it failed after a completed result was not taken, and the Turn fails in Claude Code's words",
    () =>
      Effect.gen(function* () {
        const words = "Claude Code broke.";
        const breaking = readingOneMessage(
          replayRecording(plainAnswer),
          () => [resultThat("completed")],
          words,
        );
        const { client, sessionId } = yield* sessionOn(breaking.sdk, plainAnswer);
        yield* send(client, sessionId, "First.");
        const further = yield* send(client, sessionId, "And this.");
        yield* untilStill(client, sessionId, () => breaking.read.length === 1);

        yield* breaking.goesOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.strictEqual(endOf(whole)?.message, words);
        assert.strictEqual(closingOf(whole, further), "interrupted");
      }),
  );

  for (const { closing, name, readsBefore } of [
    {
      name: "had not read when the user stopped the Turn was not taken",
      readsBefore: ["First."],
      closing: "interrupted",
    },
    {
      name: "had read and not confirmed when the user stopped the Turn stays in doubt",
      readsBefore: ["First.", "And this."],
      closing: "cancelled",
    },
  ] as const) {
    it.effect(
      `that Claude Code ${name}, and neither waits in the queue nor is handed over again as a fresh message releases it`,
      () =>
        Effect.gen(function* () {
          let queries = 0;
          const stopped = readingOneMessage(replayRecording(plainAnswer), (id) => {
            queries += 1;
            return [queries === 1 ? initOf(plainAnswer) : resultThat("completed", [id])];
          });
          const sdk = endingItsTurnOnceInterrupted(stopped.sdk);
          const { client, sessionId } = yield* sessionOn(sdk, plainAnswer);
          const first = yield* send(client, sessionId, "First.");
          const further = yield* send(client, sessionId, "And this.");
          const itemId = SessionItemId.make(randomUUID());
          yield* client.SendMessage({ sessionId, itemId, text: "Queued.", queue: true });
          if (readsBefore.length > 1) {
            yield* stopped.goesOn;
          }
          yield* untilStill(client, sessionId, () => stopped.read.length === readsBefore.length);

          yield* client.StopTurn({ sessionId });
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));
          const readByTheStop = [...stopped.read];
          yield* send(client, sessionId, "Fresh.");
          const after = yield* playUntil(client, sessionId, () => stopped.read.includes("Queued."));

          assert.strictEqual(endOf(whole)?.reason, "interrupted");
          assert.deepStrictEqual(
            [first, further].map((id) => closingOf(whole, id)),
            ["cancelled", closing],
          );
          assert.deepStrictEqual(readByTheStop, [...readsBefore]);
          assert.deepStrictEqual(
            [whole, after].map(({ queue }) => [queue.held, queue.messages.map(({ text }) => text)]),
            [
              [true, ["Queued."]],
              [false, []],
            ],
          );
          assert.deepStrictEqual(stopped.read, [...readsBefore, "Fresh.", "Queued."]);
          assert.strictEqual(closingOf(after, further), closing);
        }),
    );
  }

  for (const state of ["cancelled", "discarded", "refused"] as const) {
    it.effect(
      `that Claude Code notes ${state} before it started fails its Turn, and is handed to no other process`,
      () =>
        Effect.gen(function* () {
          const played = noting(plainAnswer, {
            edit: (lines) => neverConfirming(lines, 0, ["queued", state]),
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, plainAnswer);

          const sent = yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.strictEqual(played.queries().started, 1);
          assert.strictEqual(played.handedIn.length, 1);
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(closingOf(whole, sent), "cancelled");
        }),
    );
  }

  it.effect(
    "that Claude Code drops takes back the one sent into its Turn that Claude Code had not read, which was not taken",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
        ]);
        const { client, sessionId } = yield* sessionOn(dropping.sdk, plainAnswer);
        yield* send(client, sessionId, "First.");
        const further = yield* send(client, sessionId, "And this.");
        yield* untilStill(client, sessionId, () => dropping.read.length === 1);

        yield* dropping.goesOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));
        yield* TestClock.adjust("1 minute");

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.strictEqual(closingOf(whole, further), "interrupted");
        assert.deepStrictEqual(dropping.read, ["First."]);
      }),
  );

  it.effect(
    "that Claude Code drops leaves one that comes to the Harness Adapter before the Turn's end is saved not taken either, and the next Turn is open to one again",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
        ]);
        const held = holdingTheEnd();
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, dropping.sdk, {}, held.change),
        );
        const sessionId = yield* startSession(client, plainAnswer);
        yield* send(client, sessionId, "First.");
        yield* dropping.goesOn;
        yield* playUntil(client, sessionId, held.endHeld);

        const further = yield* send(client, sessionId, "And this.");
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* playUntil(
          client,
          sessionId,
          (found) => closingOf(found, further) === "interrupted",
        );
        yield* send(client, sessionId, "Next.");
        yield* playUntil(client, sessionId, () => dropping.read.length === 2);
        yield* send(client, sessionId, "And into it.");
        yield* playUntil(client, sessionId, () => dropping.read.length === 3);
        yield* client.StopTurn({ sessionId });
        yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.deepStrictEqual(dropping.read, ["First.", "Next.", "And into it."]);
      }),
  );

  it.effect(
    "that Claude Code drops leaves one not taken either whose answer comes only once Claude Code began a Turn of its own, before the first Turn's end is saved, and a message into that later Turn is Claude Code's",
    () =>
      Effect.gen(function* () {
        const dropping = readingOneMessage(replayRecording(plainAnswer), (id) => [
          noteOf(id, "cancelled"),
          initOf(plainAnswer),
        ]);
        const { answer, further, held, messageOf, served, sessionId, until } =
          yield* answerHeldIntoTheFailedTurn(dropping.sdk, dropping.goesOn);
        yield* dropping.saidAll;

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");
        yield* until(({ turns }) => turns.length === 2);
        const into = messageOf("Into its own.");
        yield* served.send(0, "3", into);
        yield* until(() => dropping.read.length === 2);
        yield* served.ask(0, "4", "StopTurn", {
          requestId: ClientRequestId.make(randomUUID()),
          sessionId,
        });
        yield* until(turnsEnded(2));

        assert.strictEqual(whole.turns[0]?.end?.reason, "failed");
        assert.deepStrictEqual(dropping.read, ["First.", "Into its own."]);
      }),
  );

  it.effect(
    "whose process says before it read the message that the conversation is gone leaves one not taken either whose answer comes before the Turn's end is saved",
    () =>
      Effect.gen(function* () {
        const unread = endingUnread(replayRecording(plainAnswer), {
          ends: yield* Deferred.make<void>(),
          says: goneConversation.slice(0, 1),
        });
        const { answer, further, held, until } = yield* answerHeldIntoTheFailedTurn(
          unread.sdk,
          Effect.void,
        );

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");

        assert.strictEqual(endOf(whole)?.stopReason?._tag, "ConversationGone");
        assert.strictEqual(unread.started.queries, 1);
      }),
  );

  it.effect("whose process could not be started is answered once, by a new process", () =>
    Effect.gen(function* () {
      const failure = new AgentSdkFailed({ message: "spawn EAGAIN" });
      const played = noting(plainAnswer);
      const starting = notStarting(played.sdk, failure, 1);
      const { client, sessionId } = yield* sessionOn(starting.sdk, plainAnswer);
      const [text = ""] = recordedMessages(plainAnswer);

      const sent = yield* send(client, sessionId, text);
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(starting.asked.queries, 2);
      assert.deepStrictEqual(played.handedIn, [text]);
      assert.strictEqual(endOf(whole)?.reason, "completed");
      assert.strictEqual(closingOf(whole, sent), "completed");
    }),
  );

  it.effect("fails its Turn at once where Claude Code is missing, which no other start mends", () =>
    Effect.gen(function* () {
      const failure = new ClaudeMissing({ searched: [], searchedAt: null });
      const played = noting(plainAnswer);
      const missing = notStarting(played.sdk, failure, Infinity);
      const { client, sessionId } = yield* sessionOn(missing.sdk, plainAnswer);

      yield* send(client, sessionId, recordedMessages(plainAnswer)[0] ?? "");
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(endOf(whole)?.reason, "failed");
      assert.strictEqual(endOf(whole)?.stopReason?._tag, "HarnessMissing");
      // One Turn's start looks for Claude Code a second time, once the environment was read again.
      assert.strictEqual(missing.asked.queries, 2);
      assert.deepStrictEqual(played.handedIn, []);
    }),
  );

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

describe("a message that starts a Turn on an open stream", () => {
  for (const [how, words, inTheWords] of [
    ["broke on", "Claude Code broke.", "it broke with"],
    ["ended without failing", undefined, "of that result"],
  ] as const) {
    it.effect(
      `that Claude Code read after a failed result tied to nothing, and ${how} with no word of it, fails its Turn in the words ${inTheWords}`,
      () =>
        Effect.gen(function* () {
          const ending = endingOnTheNextMessage(
            replayRecording(plainAnswer),
            "said-after-it",
            words,
          );
          const { change, ends, reportedAll } = notingTheEnds();
          const { client, sessionId } = yield* sessionOn(ending.sdk, plainAnswer, change);
          yield* send(client, sessionId, "First.");
          yield* playUntil(client, sessionId, turnsEnded(1));
          const sent = yield* send(client, sessionId, "Next.");
          yield* playUntil(client, sessionId, (found) => found.turns.length === 2);

          yield* ending.fails;
          yield* untilCommandListed(client, sessionId, "said-after-it");
          const beforeItsRead = [...ending.read];
          yield* ending.readsOn;
          yield* playUntil(client, sessionId, reportedAll);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(beforeItsRead, ["First."]);
          assert.deepStrictEqual(ending.read, ["First.", "Next."]);
          assert.deepStrictEqual(ends, ["completed", "failed"]);
          assert.strictEqual(endOf(whole)?.reason, "failed");
          assert.strictEqual(endOf(whole)?.message, words ?? wordsOfAFailedResult);
          assert.strictEqual(closingOf(whole, sent), "cancelled");
        }),
    );
  }
});

describe("a message sent into a running Turn", () => {
  it.effect(
    "that Claude Code began by itself, and that failed before the message's answer was out, was not taken, though Claude Code began another by itself, which takes one of its own",
    () =>
      Effect.gen(function* () {
        const beginning = beginningTwoTurnsOfItsOwn(
          replayRecording(plainAnswer),
          initOf(plainAnswer),
        );
        const held = holdingTheEnd(({ reason }) => reason === "failed");
        const { messageOf, served, sessionId, until } = yield* servedSessionOn(
          beginning.sdk,
          (module) => held.change(reportingAhead(module)),
        );
        const further = messageOf("And this.");
        const answer = served.holdAnswer("2");
        yield* served.send(0, "1", messageOf("First."));
        yield* until(({ turns }) => turns.length === 2);
        yield* served.send(0, "2", further);
        yield* answer.reached;
        yield* beginning.fails;
        yield* until(held.endHeld);
        yield* beginning.begunAgain;

        yield* answer.letGo;
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* until((found) => closingOf(found, further.itemId) === "interrupted");
        yield* until(({ turns }) => turns.length === 3);
        yield* served.send(0, "3", messageOf("Into the other."));
        yield* until(() => beginning.read.length === 2);
        yield* served.ask(0, "4", "StopTurn", {
          requestId: ClientRequestId.make(randomUUID()),
          sessionId,
        });
        const after = yield* until(turnsEnded(3));

        assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
        assert.deepStrictEqual(
          after.turns.map(({ harnessStarted }) => harnessStarted !== null),
          [false, true, true],
        );
        assert.deepStrictEqual(beginning.read, ["First.", "Into the other."]);
      }),
  );

  it.effect(
    "that comes to the Harness Adapter just after Claude Code completed its work is still handed to Claude Code",
    () =>
      Effect.gen(function* () {
        const [first = "", second = ""] = recordedMessages(atFinish);
        const played = noting(atFinish, { edit: secondMessageAfterTheFirstResult });
        const held = holdingTheEnd();
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, played.sdk, {}, held.change),
        );
        const sessionId = yield* startSession(client, atFinish);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, held.endHeld);

        const further = yield* send(client, sessionId, second);
        yield* held.sentInto;
        yield* held.goOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.deepStrictEqual(played.handedIn, [first, second]);
        assert.strictEqual(endOf(whole)?.reason, "completed");
        assert.strictEqual(closingOf(whole, further), "completed");
      }),
  );

  it.effect(
    "that Claude Code had not read when it failed after a completed result was not taken, and the Turn fails in Claude Code's words",
    () =>
      Effect.gen(function* () {
        const words = "Claude Code broke.";
        const breaking = readingOneMessage(
          replayRecording(plainAnswer),
          () => [resultThat("completed")],
          words,
        );
        const { client, sessionId } = yield* sessionOn(breaking.sdk, plainAnswer);
        yield* send(client, sessionId, "First.");
        const further = yield* send(client, sessionId, "And this.");
        yield* untilStill(client, sessionId, () => breaking.read.length === 1);

        yield* breaking.goesOn;
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.strictEqual(endOf(whole)?.reason, "failed");
        assert.strictEqual(endOf(whole)?.message, words);
        assert.strictEqual(closingOf(whole, further), "interrupted");
      }),
  );

  it.effect(
    "that Claude Code had not read when the user stopped the Turn was not taken, and is handed to Claude Code no more",
    () =>
      Effect.gen(function* () {
        const stopping = readingOneMessage(replayRecording(plainAnswer), () => [
          firstResultOf(plainAnswer),
        ]);
        const { client, sessionId } = yield* sessionOn(stopping.sdk, plainAnswer);
        const first = yield* send(client, sessionId, "First.");
        const further = yield* send(client, sessionId, "And this.");
        yield* untilStill(client, sessionId, () => stopping.read.length === 1);

        yield* client.StopTurn({ sessionId });
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.strictEqual(endOf(whole)?.reason, "interrupted");
        assert.deepStrictEqual(
          [first, further].map((id) => closingOf(whole, id)),
          ["cancelled", "interrupted"],
        );
        assert.deepStrictEqual(stopping.read, ["First."]);
      }),
  );

  for (const state of ["cancelled", "discarded", "refused"] as const) {
    it.effect(
      `that Claude Code notes ${state} before it started holds the Turn's end up no longer, and starts the next Turn on the same process`,
      () =>
        Effect.gen(function* () {
          const played = noting(atFinish, {
            edit: (lines) => neverConfirming(lines, 1, ["queued", state]),
          });
          const { client, sessionId } = yield* sessionOn(played.sdk, atFinish);

          const [first = "", second = ""] = recordedMessages(atFinish);
          const further = yield* bothSent(client, sessionId);
          const whole = yield* playUntil(client, sessionId, () => played.handedIn.length === 3);

          assert.strictEqual(played.queries().started, 1);
          // The recording holds no answer to it there, so how the next Turn ends says nothing.
          assert.strictEqual(whole.turns.length, 2);
          assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
          assert.strictEqual(closingOf(whole, further), "interrupted");
          assert.deepStrictEqual(played.handedIn, [first, second, second]);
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

import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport } from "./harness-contract.ts";
import { owedWorkKind } from "./host.ts";
import type { OwedWorkKind } from "./host.ts";
import { NotSignedIn, QueuedMessageId } from "./shapes.ts";
import type { SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import { inDatabase, knownOf, newMessageId, savedOf } from "./test-support/client-requests.ts";
import { killableHost } from "./test-support/host-process.ts";
import {
  backgroundTask,
  breaksAndGoesOn,
  breaksUnread,
  connect,
  dropped,
  ended,
  endsOf,
  hostOfItsOwn,
  hostWith,
  itsWords,
  neverReadAtFirst,
  neverReadAtTheGate,
  newSession,
  notRead,
  says,
  send,
  stallsThenReads,
  startsATask,
  taken,
  takenAtTheGate,
  takenInSilence,
  taskId,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const closingOf = (whole: WholeSession, id: SessionItemId) => {
  const item = whole.items.find((found) => found.id === id);
  return item === undefined ? assert.fail("The Session does not hold the message.") : item.closing;
};

/** Whether the message waits in the queue again, and is closed where it stood. */
const backInTheQueue = (id: SessionItemId) => (whole: WholeSession) =>
  closingOf(whole, id) === "interrupted" &&
  whole.queue.messages.some((message): boolean => message.id === QueuedMessageId.make(id));

const waitingIds = ({ queue }: WholeSession) => queue.messages.map(({ id }): string => id);

const answersIn = (whole: WholeSession) =>
  whole.items.flatMap(({ content }) => (content._tag === "AnswerText" ? [content.text] : []));

const itsOwnWords = "In a Turn of its own.";

const endedNotSignedIn: HarnessReport = {
  _tag: "TurnEnded",
  reason: "failed",
  message: itsOwnWords,
  stopReason: new NotSignedIn({}),
  usage: null,
};

const endsReported = (fixture: WarmAdapterFixture) =>
  fixture.seen.emittedReportTags.filter((tag) => tag === "TurnEnded").length;

const handedTexts = (fixture: WarmAdapterFixture) =>
  fixture.starts.map(({ message }) => message.text);

const untilClosing = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  id: SessionItemId,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (closingOf(whole, id) !== null) {
      return whole;
    }
  }
  return assert.fail("The message did not close.");
});

/** A Session with one ended Turn, on a stream that takes no other and is a second in ending. */
const sessionWhoseNextTurnWaits = Effect.fnUntraced(function* (client: HostClient) {
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  return sessionId;
});

/** Moves the clock until the Host, stopping in `stopping`, has stopped. */
const untilStopped = Effect.fnUntraced(function* (stopping: Fiber.Fiber<void>) {
  for (let step = 0; stopping.pollUnsafe() === undefined; step += 1) {
    if (step === 1000) {
      return assert.fail("The Host did not stop.");
    }
    yield* TestClock.adjust("100 millis");
  }
});

const waitingFixture = () => warmAdapterFixture("1 second", () => Effect.succeed(false));

describe("a sent message and the hand-over the Host owes it", () => {
  it.effect(
    "is answered once it is saved, while its hand-over still waits, and is handed over once afterwards",
    () =>
      Effect.gen(function* () {
        const fixture = waitingFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* sessionWhoseNextTurnWaits(client);

        const sent = yield* send(client, sessionId, "Hello again.");
        const savedAtTheAnswer = savedOf(dataFolder, sent);
        const knownAtTheAnswer = knownOf(dataFolder, sent);
        const handedAtTheAnswer = handedTexts(fixture);
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("1 minute");

        assert.deepStrictEqual(savedAtTheAnswer, { receipts: 1, messages: 1, owed: 1 });
        assert.strictEqual(knownAtTheAnswer, "never handed over");
        assert.deepStrictEqual(handedAtTheAnswer, ["Hello."]);
        assert.deepStrictEqual(handedTexts(fixture), ["Hello.", "Hello again."]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(knownOf(dataFolder, sent), "confirmed");
        assert.deepStrictEqual(savedOf(dataFolder, sent), { receipts: 1, messages: 1, owed: 0 });
      }),
  );

  it.effect(
    "two messages of one Session are handed over in their order, and another Session's do not wait for them",
    () =>
      Effect.gen(function* () {
        const fixture = waitingFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const waits = yield* sessionWhoseNextTurnWaits(client);
        yield* send(client, waits, worksOn);
        yield* send(client, waits, "And this.");

        const other = yield* newSession(client);
        yield* send(client, other, "Elsewhere.");
        yield* untilEnded(client, other, 1);
        const handedMeanwhile = [handedTexts(fixture), [...fixture.seen.sentInto]];
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, waits, 2);

        assert.deepStrictEqual(handedMeanwhile, [["Hello.", "Elsewhere."], []]);
        assert.deepStrictEqual(handedTexts(fixture), ["Hello.", "Elsewhere.", worksOn]);
        assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a message that starts a Turn is open until the Harness confirms it, then completed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);

        const sent = yield* send(client, sessionId, takenAtTheGate);
        yield* untilSeen(client, () => fixture.starts.length === 1);
        const before = yield* wholeOf(client, sessionId);
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.isNull(closingOf(before, sent));
        assert.strictEqual(closingOf(whole, sent), "completed");
      }),
  );

  it.effect(
    "a message sent into a Turn that the user stops before it was handed over is handed to nothing, and waits in the held queue",
    () =>
      Effect.gen(function* () {
        const fixture = waitingFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* sessionWhoseNextTurnWaits(client);
        yield* send(client, sessionId, worksOn);
        const further = yield* send(client, sessionId, "And this.");

        yield* client.StopTurn({ sessionId });
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
        assert.isTrue(backInTheQueue(further)(whole));
        assert.isTrue(whole.queue.held);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
      }),
  );

  it.effect(
    "a message that was to start a Turn on an open stream, whose Harness Adapter asks for it only after the user stopped the Turn, is handed to nothing, nor is the stop, and the stream ends",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stallsThenReads);
        yield* untilEnded(client, sessionId, 1);
        const sent = yield* send(client, sessionId, "Hello again.");

        yield* client.StopTurn({ sessionId });
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* send(client, sessionId, "Next.");
        const after = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        assert.strictEqual(savedOf(dataFolder, sent).owed, 0);
        assert.deepStrictEqual(handedTexts(fixture), [stallsThenReads, "Next."]);
        assert.deepStrictEqual(endsOf(after), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message that was to start a Turn on an open stream, whose Harness Adapter asks for it only after the Host's stop began, is handed to nothing, and waits in the queue at the next start",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client, run } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stallsThenReads);
        yield* untilEnded(client, sessionId, 1);
        const sent = yield* send(client, sessionId, "Hello again.");
        yield* untilSeen(client, () => knownOf(dataFolder, sent) === "possibly handed over");

        const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
        for (
          let step = 0;
          knownOf(dataFolder, sent) !== "never handed over" && step < 1000;
          step += 1
        ) {
          yield* Effect.yieldNow;
        }
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        yield* fixture.openTheGate;
        yield* untilStopped(stopping);
        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again, sessionId);

        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        assert.deepStrictEqual(endsOf(whole), ["completed"]);
        assert.deepStrictEqual(waitingIds(whole), [sent]);
      }),
  );

  it.effect(
    "stays owed after its first mark until the Harness Adapter has the message, and is owed anew where it goes to a new stream",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sent = yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => fixture.seen.inputs.length === 1);
        const onItsWay = [knownOf(dataFolder, sent), savedOf(dataFolder, sent).owed];
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => savedOf(dataFolder, sent).owed === 0);

        assert.deepStrictEqual(onItsWay, ["possibly handed over", 1]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(handedTexts(fixture), ["Hello.", neverReadAtTheGate]);
        assert.strictEqual(knownOf(dataFolder, sent), "confirmed");
      }),
  );

  it.effect(
    "a message sent into a Turn that fails before its Harness Adapter asks for the message is not handed over into it, and waits as a Queued Message, which goes out after the next one",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        const further = yield* send(client, sessionId, "And this.");
        yield* untilSeen(client, () => knownOf(dataFolder, further) === "possibly handed over");

        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const whole = yield* untilEnded(client, sessionId, 1);
        yield* fixture.openTheGate;
        yield* send(client, sessionId, "Next.");
        yield* untilEnded(client, sessionId, 3);

        assert.strictEqual(closingOf(whole, further), "interrupted");
        assert.deepStrictEqual<ReadonlyArray<string>>(
          whole.queue.messages.map(({ id }) => id),
          [further],
        );
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Next.", "StartTurn And this."]);
      }),
  );

  it.effect("a Session deleted while a hand-over waits is gone, with nothing left owed", () =>
    Effect.gen(function* () {
      const fixture = waitingFixture();
      const dataFolder = yield* throwawayDataFolder;
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      const sessionId = yield* sessionWhoseNextTurnWaits(client);
      const sent = yield* send(client, sessionId, "Hello again.");

      const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
      while (deleting.pollUnsafe() === undefined) {
        yield* TestClock.adjust("100 millis");
      }

      assert.deepStrictEqual(savedOf(dataFolder, sent), { receipts: 0, messages: 0, owed: 0 });
      assert.strictEqual(knownOf(dataFolder, sent), "no message");
      assert.deepStrictEqual(handedTexts(fixture), ["Hello."]);
    }),
  );
});

describe("a stream that ends with a Turn's first message never read", () => {
  it.effect(
    "has a new stream take the message once, with those sent into the Turn that were not handed over, and the Turn is answered",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        const first = yield* send(client, sessionId, neverReadAtFirst);
        const silent = yield* send(client, sessionId, takenInSilence);
        const further = yield* send(client, sessionId, "And this.");
        yield* untilSeen(client, () => fixture.seen.inputs.length === 2);

        yield* fixture.openTheGate;
        const whole = yield* untilClosing(client, sessionId, further);
        const ended = yield* untilEnded(client, sessionId, 1);

        assert.deepStrictEqual(handedTexts(fixture), [neverReadAtFirst, neverReadAtFirst]);
        assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
        assert.deepStrictEqual(endsOf(ended), ["completed"]);
        assert.deepStrictEqual(
          [first, silent, further].map((id) => closingOf(whole, id)),
          ["completed", "cancelled", "completed"],
        );
        assert.deepStrictEqual(
          [first, silent, further].map((id) => knownOf(dataFolder, id)),
          ["confirmed", "possibly handed over", "confirmed"],
        );
      }),
  );

  it.effect("and no stream reads: the Turn fails in the words of the second one's Harness", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const dataFolder = yield* throwawayDataFolder;
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      const sessionId = yield* newSession(client);

      const sent = yield* send(client, sessionId, breaksUnread);
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.strictEqual(fixture.starts.length, 2);
      assert.strictEqual(whole.turns[0]?.end?.reason, "failed");
      assert.strictEqual(whole.turns[0]?.end?.message, itsWords);
      assert.strictEqual(closingOf(whole, sent), "cancelled");
      assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
    }),
  );
});

describe("a completed end held up on a stream that then never read the Turn's first message", () => {
  it.effect("is none of the Turn's on the new stream, which ends without one: the Turn fails", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      const first = yield* send(client, sessionId, takenInSilence);
      const further = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);

      yield* Queue.offerAll(fixture.control, [
        ended("completed"),
        notRead(first, true),
        notRead(further, true),
        "ends",
      ]);
      yield* untilSeen(client, () => fixture.seen.sentInto.length === 2);
      yield* Queue.offer(fixture.control, "ends");
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.strictEqual(fixture.starts.length, 2);
      assert.deepStrictEqual(endsOf(whole), ["failed"]);
    }),
  );
});

describe("a stream that failed with a Turn's first message never read, and has not ended yet", () => {
  /** A stream with a Background Task open on it and a message of an ended Turn in doubt. */
  const withAnEarlierMessage = Effect.fnUntraced(function* () {
    const fixture = warmAdapterFixture();
    fixture.holdTheStop();
    const dataFolder = yield* throwawayDataFolder;
    const { client } = yield* hostOfItsOwn(fixture, dataFolder);
    const sessionId = yield* newSession(client);
    yield* send(client, sessionId, startsATask);
    yield* untilEnded(client, sessionId, 1);
    yield* send(client, sessionId, worksOn);
    const earlier = yield* send(client, sessionId, takenInSilence);
    yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
    yield* Queue.offer(fixture.control, ended("failed", itsWords));
    yield* untilEnded(client, sessionId, 2);
    return { client, dataFolder, earlier, fixture, sessionId };
  });

  const draining = Effect.fnUntraced(function* () {
    const stream = yield* withAnEarlierMessage();
    const { client, fixture, sessionId } = stream;
    const sent = yield* send(client, sessionId, breaksAndGoesOn);
    yield* untilSeen(client, () => endsReported(fixture) === 3);
    return { ...stream, sent };
  });

  it.effect(
    "still tells what became of an earlier message and how a Background Task closed, but takes no message and says nothing in the Turn, and only then does a new stream take the message and those sent after it",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, earlier, fixture, sent, sessionId } = yield* draining();
        const itsOwnTask = newMessageId();
        yield* Queue.offerAll(fixture.control, [
          "startsATurn",
          says(itsOwnWords),
          backgroundTask(null, itsOwnTask),
          "endsItsTurn",
          endedNotSignedIn,
        ]);
        const further = yield* send(client, sessionId, "And this.");
        yield* client.StopBackgroundTask({ sessionId, itemId: taskId });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTask"));
        const sentIntoBeforeItsEnd = [...fixture.seen.sentInto];
        yield* Queue.offerAll(fixture.control, [taken(earlier), "closesTheTask"]);
        yield* untilSeen(client, () => knownOf(dataFolder, earlier) === "confirmed");
        const beforeItsEnd = yield* untilClosing(client, sessionId, taskId);
        const openedBeforeItsEnd = fixture.seen.opened;
        yield* Queue.offer(fixture.control, "ends");
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.strictEqual(closingOf(beforeItsEnd, taskId), "completed");
        assert.strictEqual(closingOf(beforeItsEnd, earlier), "completed");
        assert.deepStrictEqual(endsOf(beforeItsEnd), ["completed", "failed", null]);
        assert.deepStrictEqual(sentIntoBeforeItsEnd, [takenInSilence]);
        assert.isNull(closingOf(beforeItsEnd, further));
        assert.strictEqual(openedBeforeItsEnd, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "failed", "completed"]);
        assert.strictEqual(closingOf(whole, sent), "completed");
        assert.strictEqual(closingOf(whole, further), "completed");
        assert.deepStrictEqual(fixture.seen.sentInto, [takenInSilence, "And this."]);
        assert.deepStrictEqual(answersIn(whole), [breaksAndGoesOn]);
        assert.isFalse(whole.items.some(({ id }) => id === itsOwnTask));
        assert.deepStrictEqual(handedTexts(fixture), [startsATask, breaksAndGoesOn]);
      }),
  );

  it.effect(
    "still tells of an earlier message once the user stopped the Turn, also behind the end of a Turn of the Harness's own: only as the stream ends is the Turn interrupted, and no new stream takes it",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, earlier, fixture, sent, sessionId } = yield* draining();

        yield* client.StopTurn({ sessionId });
        yield* untilSeen(client, () => fixture.seen.inputs.at(-1) === "StopTurn");
        yield* Queue.offerAll(fixture.control, ["startsATurn", "endsItsTurn", taken(earlier)]);
        yield* untilSeen(client, () => knownOf(dataFolder, earlier) === "confirmed");
        const beforeItsEnd = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, "ends");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.deepStrictEqual(endsOf(beforeItsEnd), ["completed", "failed", null]);
        assert.strictEqual(closingOf(beforeItsEnd, earlier), "completed");
        assert.deepStrictEqual(endsOf(whole), ["completed", "failed", "interrupted"]);
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        assert.strictEqual(closingOf(whole, taskId), "interrupted");
        assert.deepStrictEqual(handedTexts(fixture), [startsATask]);
      }),
  );

  for (const [when, stopped, end, handed] of [
    ["once the user stopped the Turn, which is then interrupted", true, "interrupted", []],
    ["while a new stream is to take the Turn", false, "failed", [takenInSilence]],
  ] as const) {
    it.effect(
      `also tells of both behind the word that it never read the message which held a completed end up, and only its own end decides the Turn's: ${when}`,
      () =>
        Effect.gen(function* () {
          const { client, dataFolder, earlier, fixture, sessionId } = yield* withAnEarlierMessage();
          const first = yield* send(client, sessionId, takenInSilence);
          const further = yield* send(client, sessionId, takenInSilence);
          yield* untilSeen(client, () => fixture.seen.sentInto.length === 2);
          yield* Queue.offerAll(fixture.control, [
            ended("completed"),
            notRead(first, true),
            ended("failed", itsWords),
            says(itsOwnWords),
          ]);
          yield* untilSeen(client, () => fixture.seen.emittedReportTags.at(-1) === "ItemReported");
          const heldUp = yield* wholeOf(client, sessionId);

          if (stopped) {
            yield* client.StopTurn({ sessionId });
            yield* untilSeen(client, () => fixture.seen.inputs.at(-1) === "StopTurn");
          }
          yield* Queue.offerAll(fixture.control, [
            notRead(further, false),
            taken(earlier),
            "closesTheTask",
          ]);
          yield* untilSeen(client, () => knownOf(dataFolder, earlier) === "confirmed");
          const beforeItsEnd = yield* untilClosing(client, sessionId, taskId);
          const knownBeforeItsEnd = knownOf(dataFolder, further);
          yield* Queue.offer(fixture.control, "ends");
          if (!stopped) {
            yield* untilSeen(client, () => fixture.starts.length === 2);
            yield* Queue.offer(fixture.control, "ends");
          }
          const whole = yield* untilEnded(client, sessionId, 3);

          assert.deepStrictEqual(endsOf(heldUp), ["completed", "failed", null]);
          assert.strictEqual(knownBeforeItsEnd, "never handed over");
          assert.strictEqual(closingOf(beforeItsEnd, earlier), "completed");
          assert.strictEqual(closingOf(beforeItsEnd, taskId), "completed");
          assert.deepStrictEqual(endsOf(beforeItsEnd), ["completed", "failed", null]);
          assert.deepStrictEqual(endsOf(whole), ["completed", "failed", end]);
          assert.deepStrictEqual(answersIn(whole), []);
          assert.deepStrictEqual(handedTexts(fixture), [startsATask, ...handed]);
        }),
    );
  }
});

describe("a stream that ends after it took a message and confirmed nothing", () => {
  for (const [which, before] of [
    ["the first message of a new stream", 0],
    ["a message that starts a Turn on an open stream", 1],
  ] as const) {
    it.effect(`hands ${which} to nothing again, and it stays an ordinary message`, () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        if (before === 1) {
          yield* send(client, sessionId, "Hello.");
          yield* untilEnded(client, sessionId, 1);
        }

        const sent = yield* send(client, sessionId, takenInSilence);
        yield* untilSeen(
          client,
          () => fixture.starts.length + fixture.seen.startTurns.length === before + 1,
        );
        yield* Queue.offer(fixture.control, "ends");
        const whole = yield* untilEnded(client, sessionId, before + 1);
        yield* send(client, sessionId, "Next.");
        yield* untilEnded(client, sessionId, before + 2);

        assert.strictEqual(whole.turns[before]?.end?.reason, "failed");
        assert.strictEqual(closingOf(whole, sent), "cancelled");
        assert.strictEqual(knownOf(dataFolder, sent), "possibly handed over");
        assert.strictEqual(
          [...fixture.starts, ...fixture.seen.startTurns].filter(
            ({ message }) => message.id === sent,
          ).length,
          1,
        );
      }),
    );
  }

  it.effect("hands a message sent into its Turn to nothing again either", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const client = yield* connect(yield* hostWith(fixture));
      const sessionId = yield* newSession(client);
      const first = yield* send(client, sessionId, worksOn);
      const further = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);

      yield* Queue.offer(fixture.control, "ends");
      const whole = yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, "Next.");
      yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(
        [first, further].map((id) => closingOf(whole, id)),
        ["completed", "cancelled"],
      );
      assert.deepStrictEqual(fixture.seen.sentInto, [takenInSilence]);
    }),
  );
});

describe("a message that a Harness which works on dropped before it started on it", () => {
  it.effect(
    "fails the Turn it was to start, on the stream, which goes on and takes the next one",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);

        const sent = yield* send(client, sessionId, dropped);
        const whole = yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, "Next.");
        const after = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(endsOf(whole), ["failed"]);
        assert.strictEqual(whole.turns[0]?.end?.message, itsWords);
        assert.strictEqual(closingOf(whole, sent), "cancelled");
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        assert.deepStrictEqual(endsOf(after), ["failed", "completed"]);
        assert.deepStrictEqual(handedTexts(fixture), [dropped]);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Next."]);
        assert.strictEqual(fixture.seen.ending, 0);
      }),
  );

  it.effect("fails its Turn where a Background Task is open on the stream, which both stay", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const client = yield* connect(yield* hostWith(fixture));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, startsATask);
      yield* untilEnded(client, sessionId, 1);

      yield* send(client, sessionId, dropped);
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
      assert.strictEqual(whole.turns[1]?.end?.message, itsWords);
      assert.isNull(closingOf(whole, taskId));
      assert.strictEqual(fixture.seen.opened, 1);
      assert.strictEqual(fixture.seen.ending, 0);
    }),
  );

  it.effect("no longer holds up the end of the Turn it was sent into, and starts the next", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const client = yield* connect(yield* hostWith(fixture));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);

      const further = yield* send(client, sessionId, dropped);
      const whole = yield* untilEnded(client, sessionId, 2);

      // The stand-in drops it as the start of a Turn too, which then fails.
      assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
      assert.strictEqual(closingOf(whole, further), "interrupted");
      assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage", `StartTurn ${dropped}`]);
    }),
  );
});

describe("a completed end held up for a message the Harness is still to take", () => {
  /** A Turn whose Harness reported it completed, held up for a further message it has. */
  const heldUp = Effect.fnUntraced(function* () {
    const fixture = warmAdapterFixture();
    fixture.holdTheStop();
    const dataFolder = yield* throwawayDataFolder;
    const { client, run } = yield* hostOfItsOwn(fixture, dataFolder);
    const sessionId = yield* newSession(client);
    yield* send(client, sessionId, worksOn);
    const further = yield* send(client, sessionId, takenInSilence);
    yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
    yield* Queue.offer(fixture.control, ended("completed"));
    yield* untilSeen(client, () => fixture.seen.emittedReportTags.at(-1) === "TurnEnded");
    return { client, dataFolder, fixture, further, run, sessionId };
  });

  for (const [how, last, end, message, then, ends, opened] of [
    [
      "fails",
      [ended("failed", itsWords), "ends"],
      "failed",
      itsWords,
      "the message waits in the held queue",
      ["failed"],
      1,
    ],
    [
      "ends without failing",
      ["ends"],
      "completed",
      null,
      "the message starts the next one",
      ["completed", null],
      2,
    ],
  ] as const) {
    it.effect(`where the stream then ${how}: the Turn is ${end}, and ${then}`, () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, further, sessionId } = yield* heldUp();

        yield* Queue.offerAll(fixture.control, [notRead(further, true), ...last]);
        yield* untilSeen(client, () => fixture.seen.open === opened - 1);
        yield* untilSeen(client, () => fixture.seen.opened === opened);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual<ReadonlyArray<string | null>>(endsOf(whole), ends);
        assert.strictEqual(whole.turns[0]?.end?.message, message);
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
        assert.strictEqual(closingOf(whole, further), "interrupted");
        assert.strictEqual(whole.queue.held, end === "failed");
        assert.strictEqual(whole.queue.messages.length, end === "failed" ? 1 : 0);
      }),
    );
  }

  it.effect(
    "does not count once the user stopped the Turn, also where the message is then reported never read: the Turn is interrupted",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, further, sessionId } = yield* heldUp();
        const open = yield* wholeOf(client, sessionId);

        yield* client.StopTurn({ sessionId });
        yield* untilSeen(client, () => fixture.seen.inputs.at(-1) === "StopTurn");
        yield* Queue.offerAll(fixture.control, [notRead(further, false), ended("interrupted")]);
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.deepStrictEqual(endsOf(open), [null]);
        assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
        assert.isTrue(backInTheQueue(further)(whole));
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
      }),
  );

  it.effect(
    "does not count once the Host stops either, which leaves the Turn open for its next start",
    () =>
      Effect.gen(function* () {
        const { dataFolder, fixture, further, run, sessionId } = yield* heldUp();

        const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
        for (let step = 0; fixture.seen.inputs.at(-1) !== "StopTurn" && step < 1000; step += 1) {
          yield* Effect.yieldNow;
        }
        const handedTheStop = fixture.seen.inputs.at(-1);
        yield* Queue.offerAll(fixture.control, [notRead(further, false), ended("interrupted")]);
        yield* untilStopped(stopping);
        const leftOpen = inDatabase(dataFolder, (db) =>
          db.prepare("SELECT end_reason FROM turns").all(),
        );
        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again, sessionId);

        assert.strictEqual(handedTheStop, "StopTurn");
        assert.deepStrictEqual(
          leftOpen.map((row) => row["end_reason"]),
          [null],
        );
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
      }),
  );

  it.effect(
    "is interrupted by a stop that comes before the message is handed over, though the Harness has nothing left to stop",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        fixture.holdTheStop();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        const further = yield* send(client, sessionId, "And this.");
        yield* Queue.offer(fixture.control, ended("completed"));
        yield* untilSeen(client, () => fixture.seen.emittedReportTags.at(-1) === "TurnEnded");

        yield* client.StopTurn({ sessionId });
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
        assert.isTrue(backInTheQueue(further)(whole));
        assert.deepStrictEqual(fixture.seen.sentInto, []);
      }),
  );
});

describe("what the Harness tells of a message after its Turn has ended", () => {
  for (const nextTurnRuns of [false, true]) {
    const meanwhile = nextTurnRuns
      ? "while the next Turn runs on the stream"
      : "while no Turn runs";
    it.effect(`is saved of that message ${meanwhile}, and changes no Turn's end`, () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        const read = yield* send(client, sessionId, takenInSilence);
        const unread = yield* send(client, sessionId, takenInSilence);
        yield* untilSeen(client, () => fixture.seen.sentInto.length === 2);
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const before = yield* untilEnded(client, sessionId, 1);
        const knownBefore = [read, unread].map((id) => knownOf(dataFolder, id));
        if (nextTurnRuns) {
          yield* send(client, sessionId, worksOn);
          yield* untilSeen(client, () => fixture.seen.startTurns.length === 1);
        }

        yield* Queue.offerAll(fixture.control, [taken(read), notRead(unread, false)]);
        const after = yield* untilWhole(client, sessionId, backInTheQueue(unread));

        assert.deepStrictEqual(knownBefore, ["possibly handed over", "possibly handed over"]);
        assert.deepStrictEqual(
          [read, unread].map((id) => closingOf(before, id)),
          ["cancelled", "cancelled"],
        );
        assert.deepStrictEqual(
          [read, unread].map((id) => knownOf(dataFolder, id)),
          ["confirmed", "never handed over"],
        );
        assert.deepStrictEqual(
          [read, unread].map((id) => closingOf(after, id)),
          ["completed", "interrupted"],
        );
        assert.deepStrictEqual<ReadonlyArray<string>>(
          after.queue.messages.map(({ id }) => id),
          [unread],
        );
        assert.deepStrictEqual(after.turns[0]?.end, before.turns[0]?.end);
        assert.deepStrictEqual(endsOf(after), nextTurnRuns ? ["failed", null] : ["failed"]);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
    );
  }
});

describe("a message the Harness never read, as it tells once its Turn has failed after a completed end", () => {
  it.effect("goes back to the queue, and out with the next message the user sends", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const dataFolder = yield* throwawayDataFolder;
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);
      const unread = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
      yield* Queue.offerAll(fixture.control, [ended("completed"), ended("failed", itsWords)]);
      const failed = yield* untilEnded(client, sessionId, 1);

      yield* Queue.offer(fixture.control, notRead(unread, false));
      const told = yield* untilWhole(client, sessionId, backInTheQueue(unread));
      const known = knownOf(dataFolder, unread);
      yield* send(client, sessionId, "Next.");
      yield* untilSeen(client, () => fixture.seen.startTurns.length === 2);

      assert.deepStrictEqual(endsOf(failed), ["failed"]);
      assert.deepStrictEqual(failed.queue.messages, []);
      assert.deepStrictEqual(
        { held: told.queue.held, ids: told.queue.messages.map(({ id }): string => id) },
        { held: true, ids: [unread] },
      );
      assert.strictEqual(known, "never handed over");
      assert.deepStrictEqual(
        fixture.seen.startTurns.map(({ message }) => message.text),
        ["Next.", takenInSilence],
      );
    }),
  );
});

describe("a Host killed", { timeout: 30_000 }, () => {
  it.effect(
    "right after it answered a message holds it, its Receipt and the hand-over, and its next start hands over nothing",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill } = yield* killableHost(dataFolder, "theNextMessage");
        const sessionId = yield* newSession(client);
        const answered = yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        const sent = yield* send(client, sessionId, "Hello again.");
        const signal = yield* kill;
        const saved = savedOf(dataFolder, sent);

        const next = warmAdapterFixture();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        const whole = yield* wholeOf(again, sessionId);
        yield* TestClock.adjust("1 minute");

        assert.strictEqual(signal, "SIGKILL");
        assert.deepStrictEqual(saved, { receipts: 1, messages: 1, owed: 1 });
        assert.deepStrictEqual(endsOf(whole), ["completed"]);
        assert.strictEqual(closingOf(whole, sent), "cancelled");
        assert.deepStrictEqual(waitingIds(whole), [sent]);
        assert.deepStrictEqual(next.starts, []);
        assert.strictEqual(savedOf(dataFolder, sent).owed, 0);
        assert.deepStrictEqual(
          [answered, sent].map((id) => knownOf(dataFolder, id)),
          ["confirmed", "never handed over"],
        );
      }),
  );

  it.effect("before it saved a message holds neither it, nor its Receipt, nor a hand-over", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill, untilStreamAsked } = yield* killableHost(dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const itemId = newMessageId();
      const sending = yield* Effect.forkChild(
        Effect.exit(client.SendMessage({ sessionId, itemId, text: "Hello again." })),
      );
      yield* untilStreamAsked;
      yield* kill;
      const unanswered = yield* Fiber.join(sending);

      assert.isTrue(Exit.isFailure(unanswered));
      assert.deepStrictEqual(savedOf(dataFolder, itemId), { receipts: 0, messages: 0, owed: 0 });
      assert.strictEqual(knownOf(dataFolder, itemId), "no message");
    }),
  );

  it.effect(
    "while a message a stream never read waits for its hand-over to a second one still owes it, and its next start hands it to nothing",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill, untilReplacementWaits } = yield* killableHost(
          dataFolder,
          "theProcessAtAReplacement",
        );
        const sessionId = yield* newSession(client);
        const sent = yield* send(client, sessionId, breaksUnread);
        yield* untilReplacementWaits;
        yield* kill;
        const saved = savedOf(dataFolder, sent);
        const known = knownOf(dataFolder, sent);

        const next = warmAdapterFixture();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        const whole = yield* wholeOf(again, sessionId);
        yield* TestClock.adjust("1 minute");

        assert.deepStrictEqual(saved, { receipts: 1, messages: 1, owed: 1 });
        assert.strictEqual(known, "never handed over");
        assert.deepStrictEqual(endsOf(whole), []);
        assert.deepStrictEqual(waitingIds(whole), [sent]);
        assert.strictEqual(savedOf(dataFolder, sent).owed, 0);
        assert.deepStrictEqual(next.starts, []);
      }),
  );

  it.effect("after it handed a message over keeps that the hand-over is in doubt", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder);
      const sessionId = yield* newSession(client);
      const sent = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => knownOf(dataFolder, sent) === "possibly handed over");
      yield* kill;

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      const whole = yield* wholeOf(again, sessionId);
      yield* TestClock.adjust("1 minute");

      assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
      assert.strictEqual(closingOf(whole, sent), "cancelled");
      assert.strictEqual(knownOf(dataFolder, sent), "possibly handed over");
      assert.deepStrictEqual(next.starts, []);
    }),
  );
});

const kindNoting = (name: string, atHostStart: OwedWorkKind["atHostStart"], done: Array<string>) =>
  owedWorkKind({
    name,
    atHostStart,
    piece: Schema.Struct({ say: Schema.String }),
    carryOut: (_sessionId, { say }) =>
      say === "fail"
        ? Effect.die(new Error("This piece fails."))
        : Effect.sync(() => void done.push(`${name}: ${say}`)),
  });

/** The kind, whose pieces that say "throw" throw as they are begun, before there is an effect. */
const throwing = (kind: ReturnType<typeof kindNoting>): ReturnType<typeof kindNoting> => ({
  ...kind,
  carryOut: (sessionId, saved, isLastTry) => {
    if (saved.includes("throw")) {
      throw new Error("This piece throws.");
    }
    return kind.carryOut(sessionId, saved, isLastTry);
  },
});

describe("a kind of owed work a Module adds", () => {
  it.effect(
    "is taken up again at the Host's next start, the oldest first and past one that fails or throws, or cancelled then, as it says",
    () =>
      Effect.gen(function* () {
        const done = new Array<string>();
        const again = throwing(kindNoting("again", "takenUpAgain", done));
        const lost = kindNoting("lost", "cancelled", done);
        const dataFolder = yield* throwawayDataFolder;
        const first = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const sessionId = yield* newSession(first.client);
        yield* first.stopHost;
        inDatabase(dataFolder, (db) => {
          const left = [
            again.owes({ say: "one" }),
            lost.owes({ say: "two" }),
            again.owes({ say: "fail" }),
            again.owes({ say: "throw" }),
            { kind: randomUUID(), saved: "{}" },
            again.owes({ say: "three" }),
          ];
          for (const { kind, saved } of left) {
            db.prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)").run(
              sessionId,
              kind,
              saved,
            );
          }
        });

        const fixture = warmAdapterFixture();
        const withKinds = { module: { ...fixture.module, owedWork: [again, lost] } };
        const { client } = yield* hostOfItsOwn(withKinds, dataFolder);
        yield* untilDoneOnTheClock(client, () => done.length === 2);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        assert.deepStrictEqual(done, ["again: one", "again: three"]);
        assert.deepStrictEqual(
          inDatabase(dataFolder, (db) => db.prepare("SELECT kind FROM owed_work").all()),
          [],
        );
      }),
  );
});

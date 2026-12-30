import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue, Schema } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { HostClient } from "./client/connection.ts";
import { owedWorkKind } from "./host.ts";
import type { OwedWorkKind } from "./host.ts";
import type { SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import { inDatabase, newMessageId } from "./test-support/client-requests.ts";
import { killableHost } from "./test-support/host-process.ts";
import {
  breaksUnread,
  connect,
  dropped,
  endsOf,
  hostOfItsOwn,
  hostWith,
  itsWords,
  neverReadAtFirst,
  newSession,
  send,
  startsATask,
  takenAtTheGate,
  takenInSilence,
  taskId,
  throwawayDataFolder,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const closingOf = (whole: WholeSession, id: SessionItemId) => {
  const item = whole.items.find((found) => found.id === id);
  return item === undefined ? assert.fail("The Session does not hold the message.") : item.closing;
};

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

const waitingFixture = () => warmAdapterFixture("1 second", () => Effect.succeed(false));

const savedOf = (dataFolder: string, id: SessionItemId) =>
  inDatabase(dataFolder, (db) => ({
    receipts: db.prepare("SELECT 1 FROM receipts WHERE request_id = ?").all(id).length,
    messages: db.prepare("SELECT 1 FROM session_items WHERE id = ?").all(id).length,
    owed: db.prepare("SELECT 1 FROM owed_work WHERE piece ->> '$.message' = ?").all(id).length,
  }));

/** What the two saved marks tell of the message. */
const knownOf = (dataFolder: string, id: SessionItemId) => {
  const marks = inDatabase(dataFolder, (db) =>
    db.prepare("SELECT handing_at, confirmed_at FROM message_hand_overs WHERE item_id = ?").get(id),
  );
  if (marks === undefined) {
    return "no message";
  }
  if (marks["handing_at"] === null) {
    return "never handed over";
  }
  return marks["confirmed_at"] === null ? "possibly handed over" : "confirmed";
};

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
    "a message sent into a Turn that the user stops before it was handed over is handed to nothing, and says that the Harness did not take it",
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
        assert.strictEqual(closingOf(whole, further), "interrupted");
        assert.deepStrictEqual(fixture.seen.sentInto, []);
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
  it.effect("goes to a new stream, where it was to start a Turn, and the old one ends", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const client = yield* connect(yield* hostWith(fixture));
      const sessionId = yield* newSession(client);

      const sent = yield* send(client, sessionId, dropped);
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.strictEqual(fixture.starts.length, 2);
      assert.strictEqual(fixture.seen.mostOpen, 1);
      assert.deepStrictEqual(endsOf(whole), ["completed"]);
      assert.strictEqual(closingOf(whole, sent), "completed");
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

  it.effect("no longer holds up the end of the Turn it was sent into", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const client = yield* connect(yield* hostWith(fixture));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);

      const further = yield* send(client, sessionId, dropped);
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.deepStrictEqual(endsOf(whole), ["completed"]);
      assert.strictEqual(closingOf(whole, further), "interrupted");
      assert.deepStrictEqual(fixture.seen.sentInto, [dropped]);
    }),
  );
});

describe("a Host killed", { timeout: 30_000 }, () => {
  it.effect(
    "right after it answered a message holds it, its Receipt and the hand-over, and its next start hands over nothing",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill } = yield* killableHost(dataFolder, "waitsForTheStreamsEnd");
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
        assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped"]);
        assert.strictEqual(closingOf(whole, sent), "cancelled");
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
        : Effect.sync(() => done.push(`${name}: ${say}`)),
  });

describe("a kind of owed work a Module adds", () => {
  it.effect(
    "is taken up again at the Host's next start, the oldest first and past one that fails, or cancelled then, as it says",
    () =>
      Effect.gen(function* () {
        const done = new Array<string>();
        const again = kindNoting("again", "takenUpAgain", done);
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
        yield* untilSeen(client, () => done.length === 2);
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

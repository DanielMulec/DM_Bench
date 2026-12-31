import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Exit, Queue } from "effect";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport } from "./harness-contract.ts";
import { Allow, HarnessMissing, NotSignedIn, QueuedMessageId, UsageLimit } from "./shapes.ts";
import type { SessionId, SessionItemId, StopReason, WholeSession } from "./shapes.ts";
import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  refusalOf,
  savedOf,
} from "./test-support/client-requests.ts";
import {
  following,
  isAnswered,
  itemOpen,
  messagesIn,
  queue,
  queueHeld,
  startedTexts,
  takesOnDefault,
  textsIn,
  waitingIds,
  waitingIn,
  waits,
  working,
} from "./test-support/queues.ts";
import { untilDeclared } from "./test-support/settings.ts";
import {
  breaksUnread,
  dropped,
  ended,
  endsOf,
  hostOfItsOwn,
  itsWords,
  newSession,
  notRead,
  says,
  send,
  startsATask,
  taken,
  takenInSilence,
  taskId,
  throwawayDataFolder,
  turnRequestId,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const queuedAs = (id: SessionItemId) => QueuedMessageId.make(id);

/** Two Queued Messages, held once the Turn before them failed; the Harness then runs one of its own. */
const heldWhileATurnRuns = Effect.fnUntraced(function* () {
  const session = yield* working();
  const { client, fixture, sessionId } = session;
  const one = yield* queue(client, sessionId, "One.");
  const two = yield* queue(client, sessionId, "Two.");
  yield* Queue.offer(fixture.control, ended("failed", itsWords));
  yield* untilEnded(client, sessionId, 1);
  yield* Queue.offer(fixture.control, "startsATurn");
  yield* untilTurns(client, sessionId, 2);
  return { ...session, one, two };
});

const heldInDatabase = (dataFolder: string) =>
  inDatabase(dataFolder, (db) => db.prepare("SELECT queue_held FROM sessions").all()).map(
    (row) => row["queue_held"],
  );

describe("Resume", () => {
  for (const { held, how } of [
    {
      how: "a Stop",
      held: Effect.fnUntraced(function* () {
        const session = yield* working();
        const { client, sessionId } = session;
        yield* queue(client, sessionId, "One.");
        yield* queue(client, sessionId, "Two.");
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 1);
        return session;
      }),
    },
    {
      how: "a failed Turn",
      held: Effect.fnUntraced(function* () {
        const session = yield* working();
        const { client, fixture, sessionId } = session;
        yield* queue(client, sessionId, "One.");
        yield* queue(client, sessionId, "Two.");
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        yield* untilEnded(client, sessionId, 1);
        return session;
      }),
    },
    {
      how: "a restart",
      held: Effect.fnUntraced(function* () {
        const { client, dataFolder, sessionId, stopHost } = yield* working();
        yield* queue(client, sessionId, "One.");
        yield* queue(client, sessionId, "Two.");
        yield* stopHost;
        const next = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        return { client: next.client, sessionId };
      }),
    },
  ]) {
    it.effect(`releases a queue held by ${how}, whose messages go out one after another`, () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* held();
        const before = yield* wholeOf(client, sessionId);

        yield* client.ResumeQueue({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(waitingIn(before), { held: true, texts: ["One.", "Two."] });
        assert.strictEqual(before.turns.length, 1);
        assert.deepStrictEqual(textsIn(whole), [worksOn, "One.", "Two."]);
        assert.deepStrictEqual(endsOf(whole).slice(1), ["completed", "completed"]);
        assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
      }),
    );
  }

  it.effect("while a Turn runs has the next message wait for that Turn's end alone", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* heldWhileATurnRuns();

      yield* client.ResumeQueue({ sessionId });
      const released = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(waitingIn(released), { held: false, texts: ["One.", "Two."] });
      assert.strictEqual(released.turns.length, 2);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "One.", "Two."]);
    }),
  );

  it.effect("holds the queue again where the next message's Turn would end a Background Task", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture(0, takesOnDefault);
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* untilDeclared(client, sessionId);
      yield* send(client, sessionId, startsATask);
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, worksOn);
      yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
      yield* queue(client, sessionId, "On the big one.");
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilWhole(client, sessionId, queueHeld);
      const { told, until } = yield* following(client, sessionId);

      yield* client.ResumeQueue({ sessionId });
      yield* until((shown) => !queueHeld(shown));
      yield* untilSeen(client, () => told.length > 2 && told.slice(-1).some(queueHeld));
      const again = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        again.queue.messages.map(({ waitsForBackgroundTasks }) => waitsForBackgroundTasks),
        [true],
      );
      assert.isTrue(itemOpen(taskId)(again));
      assert.strictEqual(again.turns.length, 2);
      assert.deepStrictEqual([fixture.seen.opened, fixture.seen.ending], [1, 0]);
    }),
  );

  it.effect(
    "under one id twice is carried out once, also where the queue is held again since",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, sessionId } = yield* heldWhileATurnRuns();
        const asked = { requestId: newRequestId(), sessionId };

        yield* Effect.all([client.ResumeQueue(asked), client.ResumeQueue(asked)], {
          concurrency: "unbounded",
        });
        const released = yield* wholeOf(client, sessionId);
        yield* client.StopTurn({ sessionId });
        yield* client.ResumeQueue(asked);
        const heldAgain = yield* untilEnded(client, sessionId, 2);
        const asAnother = yield* Effect.exit(
          client.StopTurn({ requestId: asked.requestId, sessionId }),
        );
        const receipts = inDatabase(dataFolder, (db) =>
          db.prepare("SELECT outcome FROM receipts WHERE request_id = ?").all(asked.requestId),
        );

        assert.isFalse(released.queue.held);
        assert.deepStrictEqual(waitingIn(heldAgain), { held: true, texts: ["One.", "Two."] });
        assert.strictEqual(refusalOf(asAnother), "RequestIdUsed");
        assert.deepStrictEqual(
          receipts.map((row) => row["outcome"]),
          ["accepted"],
        );
      }),
  );

  it.effect("of a queue that is not held or is empty changes nothing, and is answered", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* working();
      yield* client.ResumeQueue({ sessionId });
      yield* queue(client, sessionId, "One.");
      const before = yield* wholeOf(client, sessionId);

      yield* client.ResumeQueue({ sessionId });
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(before), { held: false, texts: ["One."] });
      assert.strictEqual(after.session.newestChange, before.session.newestChange);
      assert.deepStrictEqual(waitingIn(after), waitingIn(before));
    }),
  );

  it.effect("and its Receipt are saved together or not at all", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId } = yield* heldWhileATurnRuns();
      const asked = { requestId: newRequestId(), sessionId };
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER no_receipts BEFORE INSERT ON receipts
                 BEGIN SELECT RAISE(ABORT, 'No Receipt is saved.'); END`),
      );

      const failed = yield* Effect.exit(client.ResumeQueue(asked));
      const after = yield* wholeOf(client, sessionId);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_receipts"));
      yield* client.ResumeQueue(asked);
      const released = yield* wholeOf(client, sessionId);

      assert.isTrue(Exit.isFailure(failed));
      assert.isTrue(after.queue.held);
      assert.isFalse(released.queue.held);
    }),
  );

  it.effect("is refused for a Session that is deleted", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* heldWhileATurnRuns();
      yield* client.DeleteSession({ sessionId });

      const refused = yield* Effect.exit(client.ResumeQueue({ sessionId }));

      assert.strictEqual(refusalOf(refused), "SessionNotFound");
    }),
  );
});

interface Held {
  readonly client: HostClient;
  readonly fixture: WarmAdapterFixture;
  readonly one: SessionItemId;
  readonly sessionId: SessionId;
  readonly two: SessionItemId;
}

describe("a held queue, while a Turn runs", () => {
  for (const { act, left, name } of [
    {
      name: "a message sent into the Turn",
      act: ({ client, fixture, sessionId }: Held) =>
        Effect.gen(function* () {
          yield* send(client, sessionId, takenInSilence);
          yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
        }),
      left: ["One.", "Two."],
    },
    {
      name: "an answer to a Harness Request",
      act: ({ client, fixture, sessionId }: Held) =>
        Effect.gen(function* () {
          yield* Queue.offer(fixture.control, "offersNoAllowForSession");
          yield* untilWhole(client, sessionId, itemOpen(turnRequestId));
          yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
          yield* untilWhole(client, sessionId, isAnswered(turnRequestId));
        }),
      left: ["One.", "Two."],
    },
    {
      name: "an edit",
      act: ({ client, one, sessionId }: Held) =>
        client.EditQueuedMessage({
          sessionId,
          messageId: queuedAs(one),
          text: "Edited.",
          images: [],
        }),
      left: ["Edited.", "Two."],
    },
    {
      name: "a removal",
      act: ({ client, one, sessionId }: Held) =>
        client.RemoveQueuedMessage({ sessionId, messageId: queuedAs(one) }),
      left: ["Two."],
    },
    {
      name: "a move",
      act: ({ client, sessionId, two }: Held) =>
        client.MoveQueuedMessage({ sessionId, messageId: queuedAs(two), move: "up" }),
      left: ["Two.", "One."],
    },
    {
      name: "a Send now into the Turn",
      act: ({ client, one, sessionId }: Held) =>
        client.SendQueuedNow({ sessionId, messageId: queuedAs(one) }),
      left: ["Two."],
    },
  ]) {
    it.effect(`stays held past ${name}, also past the Turn's end`, () =>
      Effect.gen(function* () {
        const session = yield* heldWhileATurnRuns();
        const { client, fixture, sessionId } = session;

        yield* act(session);
        const after = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(waitingIn(after), { held: true, texts: left });
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: left });
        assert.deepStrictEqual(startedTexts(fixture), []);
      }),
    );
  }

  it.effect("is released by a message that is queued, behind which it goes out", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* heldWhileATurnRuns();

      yield* queue(client, sessionId, "Three.");
      const released = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* untilEnded(client, sessionId, 5);

      assert.deepStrictEqual(waitingIn(released), {
        held: false,
        texts: ["One.", "Two.", "Three."],
      });
      assert.deepStrictEqual(textsIn(whole), [worksOn, "One.", "Two.", "Three."]);
    }),
  );

  it.effect("stays held as every message is removed, for one that comes back to it", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, one, sessionId, two } = yield* heldWhileATurnRuns();

      const outcomes = yield* Effect.forEach(
        [one, two],
        (id) => client.RemoveQueuedMessage({ sessionId, messageId: queuedAs(id) }),
        { concurrency: "unbounded" },
      );
      const cleared = yield* wholeOf(client, sessionId);
      const heldOnceCleared = heldInDatabase(dataFolder);
      yield* send(client, sessionId, dropped);
      const whole = yield* untilEnded(client, sessionId, 2);
      const back = yield* untilWhole(client, sessionId, waits(dropped));

      assert.deepStrictEqual(outcomes, ["changed", "changed"]);
      assert.deepStrictEqual(waitingIn(cleared), { held: false, texts: [] });
      assert.deepStrictEqual(heldOnceCleared, [1]);
      assert.strictEqual(whole.turns.length, 2);
      assert.deepStrictEqual(waitingIn(back), { held: true, texts: [dropped] });
      assert.deepStrictEqual(startedTexts(fixture), []);
    }),
  );
});

describe("a held queue, while no Turn runs", () => {
  it.effect("is released by Send now, and by a message that starts a Turn, ahead of the rest", () =>
    Effect.gen(function* () {
      const { client, fixture, one, sessionId } = yield* heldWhileATurnRuns();
      yield* Queue.offer(fixture.control, ended("failed", itsWords));
      const held = yield* untilEnded(client, sessionId, 2);

      yield* client.SendQueuedNow({ sessionId, messageId: queuedAs(one) });
      const afterSendNow = yield* untilEnded(client, sessionId, 4);
      yield* client.StopTurn({ sessionId });
      yield* send(client, sessionId, "Now.");
      const whole = yield* untilEnded(client, sessionId, 5);

      assert.isTrue(held.queue.held);
      assert.deepStrictEqual(textsIn(afterSendNow), [worksOn, "One.", "Two."]);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "One.", "Two.", "Now."]);
      assert.deepStrictEqual(endsOf(whole).slice(2), ["completed", "completed", "completed"]);
    }),
  );
});

describe("a message sent into a Turn that ended early", () => {
  it.effect(
    "by the user's Stop waits once in the held queue where it was never handed over, in the order it was sent, and goes out after Resume",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        yield* queue(client, sessionId, "Queued before.");
        const further = yield* send(client, sessionId, "Sent into it.");
        yield* queue(client, sessionId, "Queued after.");

        yield* client.StopTurn({ sessionId });
        yield* fixture.openTheGate;
        const stopped = yield* untilEnded(client, sessionId, 1);
        yield* client.ResumeQueue({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual(endsOf(stopped), ["interrupted"]);
        assert.deepStrictEqual(waitingIn(stopped), {
          held: true,
          texts: ["Queued before.", "Sent into it.", "Queued after."],
        });
        assert.strictEqual(waitingIds(stopped)[1], further);
        assert.deepStrictEqual(textsIn(stopped), [worksOnThenReads]);
        assert.deepStrictEqual(textsIn(whole), [
          worksOnThenReads,
          "Queued before.",
          "Sent into it.",
          "Queued after.",
        ]);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
        assert.deepStrictEqual(
          [...fixture.starts, ...fixture.seen.startTurns].map(({ message }) => message.text),
          [worksOnThenReads, "Queued before.", "Sent into it.", "Queued after."],
        );
      }),
  );

  it.effect(
    "by the user's Stop waits again where it stood in the queue where Send now had sent it from there and it was never handed over, between those queued before it and after it",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        yield* queue(client, sessionId, "One.");
        const two = yield* queue(client, sessionId, "Two.");
        yield* queue(client, sessionId, "Three.");
        const outcome = yield* client.SendQueuedNow({ sessionId, messageId: queuedAs(two) });
        const sent = yield* wholeOf(client, sessionId);

        yield* client.StopTurn({ sessionId });
        yield* fixture.openTheGate;
        const stopped = yield* untilEnded(client, sessionId, 1);
        yield* client.ResumeQueue({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 4);

        const inTheirOrder = ["One.", "Two.", "Three."];
        assert.strictEqual(outcome, "sent");
        assert.deepStrictEqual(textsIn(sent), [worksOnThenReads, "Two."]);
        assert.deepStrictEqual(waitingIn(sent), { held: false, texts: ["One.", "Three."] });
        assert.deepStrictEqual(waitingIn(stopped), { held: true, texts: inTheirOrder });
        assert.deepStrictEqual(textsIn(stopped), [worksOnThenReads]);
        assert.deepStrictEqual(textsIn(whole), [worksOnThenReads, ...inTheirOrder]);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
        assert.deepStrictEqual(
          [...fixture.starts, ...fixture.seen.startTurns].map(({ message }) => message.text),
          [worksOnThenReads, ...inTheirOrder],
        );
      }),
  );

  it.effect(
    "by the user's Stop stays in the conversation and is handed to nothing where it was possibly handed over, and waits in the queue where the Harness tells before that end that it never read it",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        fixture.holdTheStop();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        const inDoubt = yield* send(client, sessionId, takenInSilence);
        const unread = yield* send(client, sessionId, takenInSilence);
        yield* untilSeen(client, () => fixture.seen.sentInto.length === 2);

        yield* client.StopTurn({ sessionId });
        yield* untilSeen(client, () => fixture.seen.inputs.at(-1) === "StopTurn");
        yield* Queue.offerAll(fixture.control, [notRead(unread, false), ended("interrupted")]);
        const stopped = yield* untilEnded(client, sessionId, 1);
        yield* client.ResumeQueue({ sessionId });
        yield* untilTurns(client, sessionId, 2);
        const whole = yield* untilWhole(
          client,
          sessionId,
          ({ queue: { messages } }) => messages.length === 0,
        );

        assert.deepStrictEqual(
          messagesIn(stopped).map(({ id }) => id),
          [stopped.items[0]?.id, inDoubt],
        );
        assert.isFalse(stopped.items.some(isNotSent));
        assert.strictEqual(knownOf(dataFolder, inDoubt), "possibly handed over");
        assert.deepStrictEqual(waitingIds(stopped), [unread]);
        assert.isTrue(stopped.queue.held);
        assert.strictEqual(messagesIn(whole).length, 3);
        assert.strictEqual(messagesIn(whole)[2]?.queuedAs, unread);
        assert.strictEqual(savedOf(dataFolder, inDoubt).owed, 0);
      }),
  );

  it.effect(
    "by a failure joins the held queue once the Harness tells after that end that it never read it, behind those queued before it",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* working();
        yield* queue(client, sessionId, "Queued before.");
        const unread = yield* send(client, sessionId, takenInSilence);
        yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
        yield* queue(client, sessionId, "Queued after.");
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const before = yield* untilEnded(client, sessionId, 1);

        yield* Queue.offer(fixture.control, notRead(unread, false));
        const after = yield* untilWhole(client, sessionId, waits(takenInSilence));

        assert.deepStrictEqual(textsIn(before), [worksOn, takenInSilence]);
        assert.deepStrictEqual(textsIn(after), [worksOn]);
        assert.deepStrictEqual(waitingIn(after), {
          held: true,
          texts: ["Queued before.", takenInSilence, "Queued after."],
        });
        assert.strictEqual(after.turns.length, 1);
      }),
  );
});

const isNotSent = ({ content }: WholeSession["items"][number]) =>
  content._tag === "UserMessage" && content.notSent;

const failedFor = (stopReason: StopReason | null): HarnessReport => ({
  _tag: "TurnEnded",
  reason: "failed",
  message: itsWords,
  stopReason,
  usage: null,
});

/** Whether each message in the conversation is told as not sent. */
const toldNotSent = (whole: WholeSession) =>
  whole.items.flatMap((item) =>
    item.content._tag === "UserMessage" ? [[item.content.text, isNotSent(item)]] : [],
  );

/** A Queued Message that a Turn was just started with, on the stream that stays, and one behind it. */
const queuedStarted = Effect.fnUntraced(function* (text: string) {
  const session = yield* working();
  const { client, fixture, sessionId } = session;
  yield* queue(client, sessionId, text);
  yield* queue(client, sessionId, "Behind it.");
  yield* Queue.offer(fixture.control, "endsItsTurn");
  yield* untilTurns(client, sessionId, 2);
  const whole = yield* wholeOf(client, sessionId);
  const itemId = messagesIn(whole)[1]?.id ?? assert.fail("The message started no Turn.");
  yield* untilSeen(client, () => fixture.seen.startTurns.length === 1);
  return { ...session, itemId };
});

describe("a Queued Message whose Turn fails", () => {
  it.effect(
    "before the Harness read it is told as not sent beside that end, and holds the rest",
    () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* working();
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 1);
        const sent = { sessionId, itemId: newMessageId(), text: worksOn };
        yield* client.SendMessage(sent);
        yield* queue(client, sessionId, breaksUnread);
        yield* queue(client, sessionId, "Behind it.");
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);

        yield* client.ResumeQueue({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(endsOf(whole), ["interrupted", "interrupted", "failed"]);
        assert.strictEqual(whole.turns[2]?.end?.message, itsWords);
        assert.isNull(whole.turns[2]?.end?.notSent);
        assert.deepStrictEqual(toldNotSent(whole), [
          [worksOn, false],
          [worksOn, false],
          [breaksUnread, true],
        ]);
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Behind it."] });
      }),
  );

  for (const { name, notSent, reports } of [
    {
      name: "as the Harness is missing is told as not sent",
      reports: (id: SessionItemId) => [notRead(id, true), failedFor(new HarnessMissing({}))],
      notSent: true,
    },
    {
      name: "as the Harness is not signed in is told as not sent, though the Harness confirmed it",
      reports: (id: SessionItemId) => [taken(id), failedFor(new NotSignedIn({}))],
      notSent: true,
    },
    {
      name: "with nothing told of its hand-over stays an ordinary message",
      reports: () => [failedFor(null)],
      notSent: false,
    },
    {
      name: "after the Harness took it stays an ordinary message",
      reports: (id: SessionItemId) => [
        taken(id),
        says("Halfway."),
        failedFor(new UsageLimit({ resetsAt: DateTime.makeUnsafe(0) })),
      ],
      notSent: false,
    },
  ]) {
    it.effect(name, () =>
      Effect.gen(function* () {
        const { client, fixture, itemId, sessionId } = yield* queuedStarted(takenInSilence);

        yield* Queue.offerAll(fixture.control, reports(itemId));
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
        assert.deepStrictEqual(toldNotSent(whole), [
          [worksOn, false],
          [takenInSilence, notSent],
        ]);
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Behind it."] });
      }),
    );
  }

  it.effect(
    "is told as not sent once the Harness tells that it never read it, also after the end",
    () =>
      Effect.gen(function* () {
        const { client, fixture, itemId, sessionId } = yield* queuedStarted(takenInSilence);
        yield* Queue.offer(fixture.control, failedFor(null));
        const before = yield* untilEnded(client, sessionId, 2);

        yield* Queue.offer(fixture.control, notRead(itemId, false));
        const after = yield* untilWhole(client, sessionId, ({ items }) => items.some(isNotSent));

        assert.isFalse(before.items.some(isNotSent));
        assert.deepStrictEqual(toldNotSent(after)[1], [takenInSilence, true]);
        assert.deepStrictEqual(after.turns[1]?.end, before.turns[1]?.end);
        assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Behind it."] });
      }),
  );
});

describe("a message that was never queued", () => {
  it.effect("is not told as not sent where its Turn fails before the Harness read it", () =>
    Effect.gen(function* () {
      const { client } = yield* hostOfItsOwn(warmAdapterFixture());
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, breaksUnread);
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.deepStrictEqual(endsOf(whole), ["failed"]);
      assert.deepStrictEqual(toldNotSent(whole), [[breaksUnread, false]]);
    }),
  );
});

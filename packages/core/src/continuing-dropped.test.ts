/**
 * What ends a continuation before the Harness has DM Bench's message (#108): the user's Stop, the setting
 * switched off, a Queued Message sent now and a delete, at each point where it waits, and what it leaves
 * in Git.
 */
import { assert, describe, it } from "@effect/vitest";
import { Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";

import type { HostClient } from "./client/connection.ts";
import { QueuedMessageId } from "./shapes.ts";
import type { SessionId } from "./shapes.ts";
import { inDatabase, newRequestId } from "./test-support/client-requests.ts";
import {
  continuationsOwed,
  endsWithContinuations,
  goingOn,
  isOwed,
} from "./test-support/continuations.ts";
import {
  betweenTwoTries,
  changeSetting,
  hostNow,
  killedWhileATurnRuns,
  leaveRunning,
  leftAlone,
  severalKilled,
  waitingAtAGate,
  waitingForALaterTry,
} from "./test-support/cut-turns.ts";
import { killableHost } from "./test-support/host-process.ts";
import { queue, textsIn, waitingIn } from "./test-support/queues.ts";
import {
  notRead,
  send,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";

const cutAlone = ["completed", "hostStopped"];

const receiptsOf = (dataFolder: string, request: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT outcome FROM receipts WHERE request_id = ?").all(request),
  ).map(({ outcome }) => outcome);

describe("the user's Stop of a continuation", { timeout: 60_000 }, () => {
  it.effect(
    "before its message is handed over is saved with its Receipt, so that no Host goes on after a kill",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { client, kill } = yield* killableHost(dataFolder, "whatComesBeforeAStream");
        yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
        const requestId = newRequestId();
        yield* client.StopTurn({ sessionId, requestId });
        const receipts = receiptsOf(dataFolder, requestId);
        const owed = isOwed(dataFolder, sessionId);
        yield* kill;

        assert.deepStrictEqual([receipts, owed], [["accepted"], false]);
        assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
          asked: 0,
          ends: cutAlone,
        });
      }),
  );

  for (const [wait, laterTries] of [
    ["60 s", 0],
    ["180 s", 1],
  ] as const) {
    it.effect(`during the wait of ${wait} ends it for good, also over a restart`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { asked, client, stopHost } = yield* waitingForALaterTry(
          dataFolder,
          sessionId,
          laterTries,
        );
        yield* client.StopTurn({ sessionId });
        const owed = isOwed(dataFolder, sessionId);
        yield* TestClock.adjust("1 hour");
        const whole = yield* wholeOf(client, sessionId);
        yield* stopHost;

        assert.isFalse(owed);
        assert.lengthOf(asked, 5 + laterTries);
        assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
          asked: 0,
          ends: endsWithContinuations(whole),
        });
      }),
    );
  }
});

const offAndOnAgain = (client: HostClient) =>
  Effect.andThen(changeSetting(client, false), changeSetting(client, true));

describe("going on with cut Turns, switched off", { timeout: 60_000 }, () => {
  it.effect("before a continuation's message is handed over leaves nothing of it", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { fixture, going, open } = waitingAtAGate();
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
      yield* changeSetting(client, false);
      const owed = isOwed(dataFolder, sessionId);
      yield* changeSetting(client, true);
      yield* open;
      yield* TestClock.adjust("10 minutes");

      assert.isFalse(owed);
      assert.deepStrictEqual(endsWithContinuations(yield* wholeOf(client, sessionId)), cutAlone);
      assert.deepStrictEqual(fixture.starts, []);
    }),
  );

  it.effect("between two tries ends the Turn that waits for the next", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
      yield* offAndOnAgain(client);
      const whole = yield* wholeOf(client, sessionId);
      yield* TestClock.adjust("10 minutes");
      const later = yield* wholeOf(client, sessionId);

      assert.lengthOf(asked, 1);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: interrupted"]);
      assert.deepStrictEqual(later.turns, whole.turns);
      assert.isFalse(isOwed(dataFolder, sessionId));
    }),
  );

  for (const [wait, laterTries] of [
    ["60 s", 0],
    ["180 s", 1],
  ] as const) {
    it.effect(`during the wait of ${wait} ends it, also where it is on again before the end`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { asked, client } = yield* waitingForALaterTry(dataFolder, sessionId, laterTries);
        yield* offAndOnAgain(client);
        const owed = isOwed(dataFolder, sessionId);
        yield* TestClock.adjust("1 hour");
        yield* wholeOf(client, sessionId);

        assert.isFalse(owed);
        assert.lengthOf(asked, 5 + laterTries);
      }),
    );
  }

  it.effect("as the Host starts ends one left from before, also where it is on again in time", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { stopHost } = yield* waitingForALaterTry(dataFolder, sessionId);
      yield* stopHost;
      const owedBefore = isOwed(dataFolder, sessionId);
      inDatabase(dataFolder, (db) => db.exec("UPDATE bench_settings SET continue_cut_turns = 0"));

      const later = goingOn(warmAdapterFixture(), worksOn);
      const { client } = yield* hostNow(later, dataFolder);
      const owedAfter = isOwed(dataFolder, sessionId);
      yield* changeSetting(client, true);
      yield* TestClock.adjust("1 hour");
      yield* wholeOf(client, sessionId);

      assert.deepStrictEqual([owedBefore, owedAfter], [true, false]);
      assert.deepStrictEqual(later.asked, []);
    }),
  );

  const handedInSilence = Effect.fnUntraced(function* () {
    const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
    const fixture = warmAdapterFixture();
    const going = goingOn(fixture, takenInSilence);
    const { client } = yield* hostNow(going, dataFolder);
    yield* untilTurns(client, sessionId, 3);
    yield* untilSeen(client, () => going.asked.length === 1);
    yield* changeSetting(client, false);
    const [{ message } = assert.fail("None went on.")] = going.asked;
    return { client, fixture, going, message, sessionId };
  });

  it.effect("leaves one whose message a Harness was handed as it is", () =>
    Effect.gen(function* () {
      const { client, fixture, message, sessionId } = yield* handedInSilence();
      yield* Queue.offerAll(fixture.control, [
        { _tag: "MessageTaken", id: message.id, rawId: null },
        "endsItsTurn",
      ]);
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: completed"]);
    }),
  );

  it.effect("makes no further try of one whose message the Harness then never read", () =>
    Effect.gen(function* () {
      const { client, fixture, going, message, sessionId } = yield* handedInSilence();
      yield* Queue.offerAll(fixture.control, [notRead(message.id, true), "ends"]);
      yield* untilDoneOnTheClock(client, () => fixture.seen.ending === 1);
      yield* TestClock.adjust("1 second");
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 hour");
      yield* wholeOf(client, sessionId);

      assert.lengthOf(going.asked, 1);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: interrupted"]);
    }),
  );
});

describe("a Queued Message in a Session with a continuation", { timeout: 60_000 }, () => {
  const killedWithOneQueued = Effect.fnUntraced(function* () {
    const dataFolder = yield* throwawayDataFolder;
    const { client, kill } = yield* killableHost(dataFolder, "theClock");
    const sessionId = yield* leaveRunning(client, dataFolder);
    const messageId = QueuedMessageId.make(yield* queue(client, sessionId, "Queued."));
    yield* kill;
    return { dataFolder, messageId, sessionId };
  });

  it.effect("starts its Turn in its place before its message is handed over", () =>
    Effect.gen(function* () {
      const { dataFolder, messageId, sessionId } = yield* killedWithOneQueued();
      const { fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
      const outcome = yield* client.SendQueuedNow({ sessionId, messageId });
      yield* open;
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("10 minutes");
      yield* wholeOf(client, sessionId);

      assert.strictEqual(outcome, "sent");
      assert.deepStrictEqual(
        fixture.starts.map(({ message }) => message.text),
        ["Queued."],
      );
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "completed"]);
      assert.isFalse(isOwed(dataFolder, sessionId));
    }),
  );

  it.effect("starts its Turn in its place as the queue is resumed", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWithOneQueued();
      const { fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
      yield* client.ResumeQueue({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* open;
      yield* TestClock.adjust("10 minutes");
      yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        fixture.starts.map(({ message }) => message.text),
        ["Queued."],
      );
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "completed"]);
    }),
  );

  it.effect("takes its place also where no Harness can be handed it", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWithOneQueued();
      inDatabase(dataFolder, (db) => db.exec("UPDATE queued_messages SET text = '/clear'"));
      const { fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.tries === 1);
      yield* client.ResumeQueue({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* open;
      yield* TestClock.adjust("10 minutes");
      const later = yield* wholeOf(client, sessionId);

      assert.strictEqual(whole.turns[2]?.end?.notSent?._tag, "HeldBack");
      assert.deepStrictEqual(fixture.starts, []);
      assert.deepStrictEqual(later.turns, whole.turns);
      assert.isFalse(isOwed(dataFolder, sessionId));
    }),
  );

  it.effect("starts its Turn between two of its tries, whose Turn then ends", () =>
    Effect.gen(function* () {
      const { dataFolder, messageId, sessionId } = yield* killedWithOneQueued();
      const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
      const outcome = yield* client.SendQueuedNow({ sessionId, messageId });
      const whole = yield* untilEnded(client, sessionId, 4);
      yield* TestClock.adjust("10 minutes");
      yield* wholeOf(client, sessionId);

      assert.strictEqual(outcome, "sent");
      assert.lengthOf(asked, 1);
      assert.deepStrictEqual(endsWithContinuations(whole), [
        ...cutAlone,
        "goes on: interrupted",
        "completed",
      ]);
      assert.deepStrictEqual(textsIn(whole), ["Hello.", worksOn, "Queued."]);
    }),
  );

  it.effect("goes into its Turn once its message was handed over", () =>
    Effect.gen(function* () {
      const { dataFolder, messageId, sessionId } = yield* killedWithOneQueued();
      const fixture = warmAdapterFixture();
      const going = goingOn(fixture, worksOn);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilTurns(client, sessionId, 3);
      const outcome = yield* client.SendQueuedNow({ sessionId, messageId });
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.strictEqual(outcome, "sent");
      assert.lengthOf(fixture.starts, 1);
      assert.deepStrictEqual(fixture.seen.sentInto, ["Queued."]);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: completed"]);
      assert.deepStrictEqual(waitingIn(whole).texts, []);
    }),
  );
});

describe("a Session deleted before it goes on", { timeout: 60_000 }, () => {
  const atOnce = Math.min(6, cpus().length);

  it.effect("while it waits for a place to start leaves its place in the line to the next", () =>
    Effect.gen(function* () {
      const { dataFolder, sessions } = yield* severalKilled(atOnce + 2);
      const { fixture, going, open } = waitingAtAGate();
      const { client } = yield* hostNow(going, dataFolder);
      const [waiting = assert.fail("None waits."), last = assert.fail("None is last.")] =
        sessions.slice(atOnce);
      yield* untilSeen(
        client,
        () =>
          sessions.filter((id) => continuationsOwed(dataFolder, id)[0]?.tries === 1).length ===
          atOnce,
      );
      yield* client.DeleteSession({ sessionId: waiting });
      yield* open;
      yield* untilTurns(client, last, 3);
      yield* TestClock.adjust("10 minutes");
      yield* client.DescribeHost();

      assert.lengthOf(going.asked, atOnce + 1);
      assert.lengthOf(fixture.starts, atOnce + 1);
      assert.isFalse(isOwed(dataFolder, waiting));
    }),
  );

  it.effect("while another stream is prepared for its next try starts none", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
      yield* client.DeleteSession({ sessionId });
      yield* TestClock.adjust("1 hour");
      yield* client.DescribeHost();

      assert.lengthOf(asked, 1);
      assert.deepStrictEqual(
        inDatabase(dataFolder, (db) =>
          db.prepare("SELECT kind FROM owed_work WHERE session_id = ?").all(sessionId),
        ),
        [],
      );
    }),
  );
});

const isRemoved = (client: HostClient, unsaved: () => ReadonlyArray<string>) =>
  untilSeen(client, () => unsaved().length === 0);

describe("the first Snapshot of a Turn that was to go on", { timeout: 60_000 }, () => {
  const inARepository = Effect.gen(function* () {
    const folder = yield* throwawayDataFolder;
    const git = (...args: ReadonlyArray<string>) =>
      execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", timeout: 10_000 });
    git("init", "-q");
    const { dataFolder, sessionId } = yield* killedWhileATurnRuns(worksOn, folder);
    const turnsWithSnapshots = () =>
      new Set(
        git("for-each-ref", "--format=%(refname)", `refs/dm-bench/snapshots/${sessionId}/`)
          .split("\n")
          .flatMap((ref) => ref.split("/")[4] ?? []),
      );
    const turnsSaved = () =>
      new Set(
        inDatabase(dataFolder, (db) => db.prepare("SELECT id FROM turns").all()).map(({ id }) =>
          String(id),
        ),
      );
    const unsaved = () => {
      const saved = turnsSaved();
      return [...turnsWithSnapshots()].filter((turn) => !saved.has(turn));
    };
    return { dataFolder, sessionId, unsaved };
  });

  for (const [what, drops] of [
    [
      "a message of the user's",
      (client: HostClient, sessionId: SessionId) => send(client, sessionId, "Something else."),
    ],
    [
      "the user's Stop",
      (client: HostClient, sessionId: SessionId) => client.StopTurn({ sessionId }),
    ],
    ["the setting switched off", (client: HostClient) => changeSetting(client, false)],
  ] as const) {
    it.effect(`leaves no ref in Git where ${what} came before the message was handed over`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId, unsaved } = yield* inARepository;
        const { going, open } = waitingAtAGate();
        const { client } = yield* hostNow(going, dataFolder);
        yield* untilSeen(client, () => unsaved().length === 1);
        yield* drops(client, sessionId);
        yield* open;
        yield* isRemoved(client, unsaved);
        yield* TestClock.adjust("10 minutes");
        yield* client.DescribeHost();

        assert.deepStrictEqual(going.asked, []);
        assert.deepStrictEqual(unsaved(), []);
      }),
    );
  }

  it.effect("leaves no ref in Git where a kill of the Host came before, once it goes on", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId, unsaved } = yield* inARepository;
      const { client, kill } = yield* killableHost(dataFolder, "whatComesBeforeAStream");
      yield* untilSeen(client, () => unsaved().length === 1);
      yield* kill;
      const [left] = unsaved();
      const { client: back } = yield* hostNow(
        goingOn(warmAdapterFixture(), ({ message }) => message.text),
        dataFolder,
      );
      const whole = yield* untilEnded(back, sessionId, 3);
      yield* isRemoved(back, unsaved);

      assert.isString(left);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: completed"]);
      assert.strictEqual(whole.turns[2]?.snapshots?.before._tag, "SnapshotTaken");
    }),
  );
});

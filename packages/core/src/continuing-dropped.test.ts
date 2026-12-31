import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { HostClient } from "./client/connection.ts";
import type { HostOptions } from "./host.ts";
import { unsavedSnapshotPieces } from "./sending/continuation-pieces.ts";
import { QueuedMessageId, TurnId } from "./shapes.ts";
import type { SessionId } from "./shapes.ts";
import {
  inDatabase,
  knownOf,
  newRequestId,
  onItsWay,
  refusalOf,
} from "./test-support/client-requests.ts";
import { endsWithContinuations, goingOn, isOwed } from "./test-support/continuations.ts";
import {
  assertBegunUnhanded,
  betweenTwoTries,
  changeSetting,
  hostNow,
  killedWhileATurnRuns,
  leaveRunning,
  leftAlone,
  waitingAtAGate,
  waitingForALaterTry,
} from "./test-support/cut-turns.ts";
import { heldDatabase } from "./test-support/held-database.ts";
import { standInGit, untilTheGit, withSearchPath } from "./test-support/hanging-git.ts";
import { killableHost } from "./test-support/host-process.ts";
import { queue, textsIn, waitingIn } from "./test-support/queues.ts";
import {
  ended,
  itsWords,
  notRead,
  send,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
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
        const { client, kill, untilTrustAsked } = yield* killableHost(
          dataFolder,
          "whatComesBeforeAStream",
        );
        yield* untilTrustAsked;
        assertBegunUnhanded(dataFolder, sessionId);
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
        const { asked, client, nextTry, stopHost } = yield* waitingForALaterTry(
          dataFolder,
          sessionId,
          laterTries,
        );
        yield* client.StopTurn({ sessionId });
        const owed = isOwed(dataFolder, sessionId);
        yield* untilSeen(client, () => !nextTry.stillWaits());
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

const titleOf = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT title FROM sessions WHERE id = ?").get(sessionId),
  )?.["title"];

const offAndOnAgain = (client: HostClient) =>
  Effect.andThen(changeSetting(client, false), changeSetting(client, true));

/** Counts the Host's readings of DM Bench's own settings, each from right before it asks for the connection. */
const countingSettingsReadings = () => {
  const spans = new Array<Tracer.NativeSpan>();
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const readings = () =>
    spans.filter(({ attributes }) =>
      String(attributes.get("db.query.text")).includes("FROM bench_settings"),
    ).length;
  return { readings, tracer };
};

describe("going on with cut Turns, switched off", { timeout: 60_000 }, () => {
  it.effect("before a continuation's message is handed over leaves nothing of it", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { came, fixture, going, left, open } = waitingAtAGate();
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => came() === 1);
      assertBegunUnhanded(dataFolder, sessionId);
      yield* changeSetting(client, false);
      const owed = isOwed(dataFolder, sessionId);
      // The recording of Project Trust ends with the start, on a clock that stands.
      yield* untilSeen(client, () => left() === 1);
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
      const { asked, client, nextTry } = yield* betweenTwoTries(dataFolder, sessionId);
      yield* offAndOnAgain(client);
      yield* untilSeen(client, () => !nextTry.stillWaits());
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
        const { asked, client, nextTry } = yield* waitingForALaterTry(
          dataFolder,
          sessionId,
          laterTries,
        );
        yield* offAndOnAgain(client);
        const owed = isOwed(dataFolder, sessionId);
        yield* untilSeen(client, () => !nextTry.stillWaits());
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

  const handedWhileOn = Effect.fnUntraced(function* (migrations?: HostOptions["migrations"]) {
    const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
    const fixture = warmAdapterFixture();
    const going = goingOn(fixture, takenInSilence);
    const { client } = yield* hostNow(going, dataFolder, migrations);
    yield* untilTurns(client, sessionId, 3);
    yield* untilSeen(client, () => going.asked.length === 1);
    const [{ message } = assert.fail("None went on.")] = going.asked;
    return { client, dataFolder, fixture, going, message, sessionId };
  });

  const handedInSilence = (migrations?: HostOptions["migrations"]) =>
    Effect.tap(handedWhileOn(migrations), ({ client }) => changeSetting(client, false));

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

  it.effect("leaves its next try to one a Harness was handed, where it is on again by then", () =>
    Effect.gen(function* () {
      const { client, fixture, going, message, sessionId } = yield* handedInSilence();
      yield* changeSetting(client, true);
      yield* Queue.offerAll(fixture.control, [notRead(message.id, true), "ends"]);
      yield* untilDoneOnTheClock(client, () => going.asked.length === 2);

      assert.deepStrictEqual(
        going.asked.map(({ message: { id } }) => id),
        [message.id, message.id],
      );
      assert.deepStrictEqual(endsWithContinuations(yield* wholeOf(client, sessionId)), [
        ...cutAlone,
        "goes on: null",
      ]);
    }),
  );

  it.effect("is looked at again as a try begins", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
      inDatabase(dataFolder, (db) => db.exec("UPDATE bench_settings SET continue_cut_turns = 0"));
      yield* TestClock.adjust("1 second");
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.lengthOf(asked, 1);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: interrupted"]);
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

  for (const [ends, end] of [
    [["ends"], "interrupted"],
    [[ended("failed", itsWords)], "failed"],
  ] as const) {
    it.effect(
      `makes no further try of such a one, whose Turn is ${end}, also where it is on again before the Harness ends it`,
      () =>
        Effect.gen(function* () {
          const { client, dataFolder, fixture, going, message, sessionId } =
            yield* handedInSilence();
          yield* Queue.offer(fixture.control, notRead(message.id, true));
          yield* untilSeen(client, () => knownOf(dataFolder, message.id) === "never handed over");
          const owed = isOwed(dataFolder, sessionId);
          yield* changeSetting(client, true);
          yield* Queue.offerAll(fixture.control, ends);
          const whole = yield* untilEnded(client, sessionId, 3);
          yield* TestClock.adjust("1 hour");
          yield* wholeOf(client, sessionId);

          assert.isFalse(owed);
          assert.lengthOf(going.asked, 1);
          assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, `goes on: ${end}`]);
        }),
    );
  }

  it.effect("leaves the user's Stop to such a one whose Harness goes on with its stream", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, going, message, sessionId } = yield* handedInSilence();
      yield* Queue.offer(fixture.control, notRead(message.id, false));
      yield* untilSeen(client, () => knownOf(dataFolder, message.id) === "never handed over");
      const runsOn = endsWithContinuations(yield* wholeOf(client, sessionId));
      const before = [...fixture.seen.inputs];
      yield* client.StopTurn({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 hour");
      yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(runsOn, [...cutAlone, "goes on: null"]);
      assert.deepStrictEqual([before, fixture.seen.inputs], [[], ["StopTurn"]]);
      assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: interrupted"]);
      assert.lengthOf(going.asked, 1);
    }),
  );

  it.effect("leaves such a one the completed end its Harness told before it", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, going, message, sessionId } = yield* handedWhileOn();
      const further = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => fixture.seen.sentInto.length === 1);
      // The Host takes a stream's reports in their order: once it has the name, it has the end.
      yield* Queue.offerAll(fixture.control, [
        ended("completed"),
        { _tag: "ConversationNamed", name: "Named after the end" },
      ]);
      yield* untilSeen(client, () => titleOf(dataFolder, sessionId) === "Named after the end");
      const held = yield* wholeOf(client, sessionId);
      yield* changeSetting(client, false);
      yield* Queue.offerAll(fixture.control, [notRead(message.id, true), notRead(further, true)]);
      yield* untilSeen(client, () =>
        [message.id, further].every((id) => knownOf(dataFolder, id) === "never handed over"),
      );
      yield* Queue.offer(fixture.control, "ends");
      const whole = yield* untilWhole(client, sessionId, ({ turns }) => !!turns[2]?.end);

      assert.strictEqual(endsWithContinuations(held)[2], "goes on: null");
      assert.strictEqual(endsWithContinuations(whole)[2], "goes on: completed");
      assert.lengthOf(going.asked, 1);
    }),
  );

  const overlapping = Effect.fnUntraced(function* (first: "theReport" | "theSwitch") {
    const database = heldDatabase();
    const { readings, tracer } = countingSettingsReadings();
    const handed = yield* Effect.withTracer(handedInSilence(database.migrations), tracer);
    const { client, fixture, message } = handed;
    const { letGo } = yield* database.hold;
    const before = readings();
    const until = Effect.fnUntraced(function* (done: () => boolean) {
      yield* Effect.repeat(onItsWay(client, Effect.void), { until: done, times: 100 });
      assert.isTrue(done());
    });
    const readsTheSettings = until(() => readings() === before + 1);
    const switchOn = onItsWay(client, changeSetting(client, true));
    const report = Queue.offer(fixture.control, notRead(message.id, true)).pipe(
      Effect.andThen(until(() => fixture.seen.emittedReportTags.includes("MessageNeverRead"))),
    );
    const switching =
      first === "theSwitch"
        ? yield* switchOn.pipe(Effect.tap(readsTheSettings), Effect.tap(report))
        : yield* report.pipe(Effect.andThen(readsTheSettings), Effect.andThen(switchOn));
    yield* letGo;
    assert.isTrue(Exit.isSuccess(yield* Fiber.join(switching)));
    yield* untilSeen(client, () => knownOf(handed.dataFolder, message.id) === "never handed over");
    const owed = isOwed(handed.dataFolder, handed.sessionId);
    yield* Queue.offer(fixture.control, "ends");
    return { ...handed, owed };
  });

  it.effect(
    "makes the next try of such a one where the switch on came just before the report",
    () =>
      Effect.gen(function* () {
        const { client, going, owed } = yield* overlapping("theSwitch");
        yield* untilDoneOnTheClock(client, () => going.asked.length === 2);

        assert.isTrue(owed);
      }),
  );

  it.effect(
    "makes no further try of such a one where the switch on came just after the report",
    () =>
      Effect.gen(function* () {
        const { client, going, owed, sessionId } = yield* overlapping("theReport");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 hour");
        yield* wholeOf(client, sessionId);

        assert.isFalse(owed);
        assert.deepStrictEqual(endsWithContinuations(whole), [...cutAlone, "goes on: interrupted"]);
        assert.lengthOf(going.asked, 1);
      }),
  );

  it.effect("takes such a one off the list in the save that its message was never read", () =>
    Effect.gen(function* () {
      const database = heldDatabase();
      const { dataFolder, fixture, message, sessionId } = yield* handedInSilence(
        database.migrations,
      );
      const saved = () => [knownOf(dataFolder, message.id), isOwed(dataFolder, sessionId)] as const;
      const { letGo, letOneThrough } = yield* database.hold;
      yield* Queue.offer(fixture.control, notRead(message.id, false));
      const seen = [saved()];
      yield* Effect.repeat(
        Effect.andThen(
          letOneThrough,
          Effect.sync(() => seen.push(saved())),
        ),
        { until: () => !isOwed(dataFolder, sessionId), times: 100 },
      );
      yield* letGo;

      assert.deepStrictEqual(seen.at(-1), ["never handed over", false]);
      for (const step of seen.slice(0, -1)) {
        assert.deepStrictEqual(step, ["possibly handed over", true]);
      }
    }),
  );

  it.effect("makes no further try of such a one where it is on again before that is due", () =>
    Effect.gen(function* () {
      const { client, fixture, going, message, sessionId } = yield* handedInSilence();
      yield* Queue.offerAll(fixture.control, [notRead(message.id, true), "ends"]);
      yield* untilSeen(client, () => fixture.seen.open === 0);
      yield* changeSetting(client, true);
      yield* TestClock.adjust("1 hour");
      const whole = yield* untilEnded(client, sessionId, 3);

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
      const { came, fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => came() === 1);
      assertBegunUnhanded(dataFolder, sessionId);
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
      const { came, fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => came() === 1);
      assertBegunUnhanded(dataFolder, sessionId);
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
      const { came, fixture, going, open } = waitingAtAGate(1);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilSeen(client, () => came() === 1);
      assertBegunUnhanded(dataFolder, sessionId);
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
  it.effect("while another stream is prepared for its next try starts none", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { asked, client, nextTry } = yield* betweenTwoTries(dataFolder, sessionId);
      yield* client.DeleteSession({ sessionId });
      yield* untilSeen(client, () => !nextTry.stillWaits());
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

const removalsOwed = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT 1 FROM owed_work WHERE session_id = ? AND kind = ?")
      .all(sessionId, unsavedSnapshotPieces.name),
  ).length;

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

  /** A `git` that notes what it is asked and waits at each `at` between `holds` and `letsGo`. */
  const gitHeldAt = Effect.fnUntraced(function* (at: string) {
    const git = yield* standInGit((folder) =>
      [
        `echo "$*" >> "${folder}/asked"`,
        `case "$*" in *"${at}"*)`,
        `  if [ -e "${folder}/held" ]; then touch "${folder}/waits"; fi`,
        `  while [ -e "${folder}/held" ]; do sleep 0.01; done;;`,
        `esac`,
      ].join("\n"),
    );
    const held = join(git.wrapper, "held");
    return {
      searchPath: git.searchPath,
      asked: () => readFileSync(join(git.wrapper, "asked"), "utf8"),
      holds: Effect.sync(() => writeFileSync(held, "")),
      untilItWaits: untilTheGit(git, () => existsSync(join(git.wrapper, "waits"))),
      letsGo: Effect.sync(() => rmSync(held)),
    };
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

  it.effect(
    "leaves no ref in Git where the user's Stop came before and a kill of the Host cut the delete after it",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId, unsaved } = yield* inARepository;
        const git = yield* gitHeldAt("rev-parse --verify --quiet");
        const { client, kill, untilTrustAsked } = yield* killableHost(
          dataFolder,
          "whatComesBeforeAStream",
          { searchPath: git.searchPath },
        );
        yield* untilTrustAsked;
        assertBegunUnhanded(dataFolder, sessionId);
        const captured = unsaved();
        // The removal that the Stop owes waits behind this one, which waits in Git.
        const { kind, saved } = unsavedSnapshotPieces.owes({ turn: TurnId.make(randomUUID()) });
        inDatabase(dataFolder, (db) =>
          db
            .prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)")
            .run(sessionId, kind, saved),
        );
        yield* git.holds;
        yield* client.StopTurn({ sessionId });
        yield* git.untilItWaits;
        const owedAtTheStop = removalsOwed(dataFolder, sessionId);
        yield* onItsWay(client, client.DeleteSession({ sessionId }));
        const isBeingDeleted = Effect.map(
          Effect.exit(client.ResumeQueue({ sessionId })),
          (exit) => refusalOf(exit) === "SessionNotFound",
        );
        yield* Effect.repeat(isBeingDeleted, { until: (is) => is, times: 1000 });
        assert.isTrue(yield* isBeingDeleted);
        yield* git.letsGo;
        yield* untilSeen(client, () => removalsOwed(dataFolder, sessionId) === 0);
        yield* kill;

        const { client: back } = yield* hostNow(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(back, sessionId);

        assert.lengthOf(captured, 1);
        assert.strictEqual(owedAtTheStop, 2);
        assert.deepStrictEqual(endsWithContinuations(whole), cutAlone);
        assert.deepStrictEqual(unsaved(), []);
      }),
  );

  it.effect("points no ref in Git at one still being captured at the user's Stop", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId, unsaved } = yield* inARepository;
      const git = yield* gitHeldAt("Side: before");
      yield* git.holds;
      yield* withSearchPath(git.searchPath);
      const going = goingOn(warmAdapterFixture(), worksOn);
      const { client } = yield* hostNow(going, dataFolder);
      yield* git.untilItWaits;
      yield* client.StopTurn({ sessionId });
      const owedAtTheStop = removalsOwed(dataFolder, sessionId);
      yield* git.letsGo;
      yield* untilSeen(client, () => removalsOwed(dataFolder, sessionId) === 0);

      assert.strictEqual(owedAtTheStop, 1);
      assert.notMatch(git.asked(), /update-ref .*\/before /u);
      assert.deepStrictEqual(unsaved(), []);
      assert.deepStrictEqual(going.asked, []);
    }),
  );
});

/**
 * What the Host makes of what its last run left, before it takes a Client Request (#106): each message
 * by its two marks (ADR 0025), the Turns left open and the queues. Its last run is killed, by the id
 * its process had from its start.
 */
import { assert, describe, it, vi } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Option, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { whileConnectionLost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import {
  connectionPath,
  QueuedMessageId,
  SessionId,
  SnapshotTaken,
  TurnChanges,
  TurnSnapshots,
} from "./shapes.ts";
import type { SessionItemId, WholeSession } from "./shapes.ts";
import { coreMigrations } from "./host.ts";
import { OwedWork } from "./owed-work.ts";
import { oweSecondSnapshotsOf } from "./sending/second-snapshots.ts";
import { SessionRecords } from "./session-records.ts";
import { filesFolderName } from "./stored-images.ts";
import { inDatabase, knownOf, newMessageId, savedOf } from "./test-support/client-requests.ts";
import { repositoryWithAGitThatHangs, untilTheGit } from "./test-support/hanging-git.ts";
import { heldDatabase } from "./test-support/held-database.ts";
import { killableHost } from "./test-support/host-process.ts";
import { servicesOn } from "./test-support/host-services.ts";
import { untilDeclared } from "./test-support/settings.ts";
import {
  access,
  breaksUnread,
  connect,
  endsOf,
  failsInSilence,
  hostAt,
  hostOfItsOwn,
  itsWords,
  newSession,
  notRead,
  send,
  takenAtTheGate,
  takenInSilence,
  throwawayDataFolder,
  toMillis,
  untilEnded,
  untilSeen,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const queue = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = newMessageId();
    yield* client.SendMessage({ sessionId, itemId, text, queue: true });
    return itemId;
  });

const waitingIn = ({ queue: { held, messages } }: WholeSession) => ({
  held,
  texts: messages.map(({ text }) => text),
});

const shownMessages = (whole: WholeSession) =>
  whole.items.flatMap(({ closing, content, id }) =>
    content._tag === "UserMessage" && !content.backInQueue
      ? [{ id, text: content.text, queuedAs: content.queuedAs, closing }]
      : [],
  );

const textsIn = (whole: WholeSession) => shownMessages(whole).map(({ text }) => text);

const handedTo = ({ seen, starts }: WarmAdapterFixture) => [
  ...[...starts, ...seen.startTurns].map(({ message }) => message.text),
  ...seen.sentInto,
];

const rowOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenList().pipe(
    Stream.runHead,
    Effect.map((head) =>
      head._tag === "Some" && head.value._tag === "WholeList"
        ? head.value.projects.flatMap(({ sessions }) => sessions).find(({ id }) => id === sessionId)
        : undefined,
    ),
  );

/**
 * A Session whose first Turn has ended and whose next waits, killed with its Host: its message, the one
 * sent into it and those queued were handed to nothing.
 */
const killedBeforeTheFirstMark = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theNextMessage");
  const sessionId = yield* newSession(client);
  const answered = yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  yield* untilDeclared(client, sessionId);
  yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
  const starting = yield* send(client, sessionId, "Start.");
  yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
  const queuedBefore = yield* queue(client, sessionId, "Queued before.");
  const sentInto = yield* send(client, sessionId, "And this.");
  const queuedAfter = yield* queue(client, sessionId, "Queued after.");
  const known = () =>
    [answered, starting, sentInto, queuedBefore, queuedAfter].map((id) => knownOf(dataFolder, id));
  const asSetUp = [
    "confirmed",
    "never handed over",
    "never handed over",
    "no message",
    "no message",
  ];
  assert.deepStrictEqual(known(), asSetUp);
  yield* kill;
  assert.deepStrictEqual(known(), asSetUp);
  return { dataFolder, sessionId, starting, sentInto };
});

/** What the Host's next start changes of the queue and the owed work, over all Sessions. */
const recoveredOf = (dataFolder: string) =>
  inDatabase(dataFolder, (db) => {
    const column = (query: string) =>
      db
        .prepare(query)
        .all()
        .map(({ found }) => found);
    return {
      held: column("SELECT queue_held AS found FROM sessions ORDER BY rowid"),
      waiting: column("SELECT text AS found FROM queued_messages ORDER BY place"),
      owed: column("SELECT kind AS found FROM owed_work ORDER BY id"),
    };
  });

describe("a message with no first mark as the Host was killed", { timeout: 60_000 }, () => {
  it.effect(
    "waits first in the held queue, several in the order they were sent, and neither it nor the Turn it alone started is shown",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sentInto, sessionId, starting } = yield* killedBeforeTheFirstMark();

        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const whole = yield* wholeOf(client, sessionId);
        const row = yield* rowOf(client, sessionId);
        yield* TestClock.adjust("1 minute");

        assert.deepStrictEqual(waitingIn(whole), {
          held: true,
          texts: ["Start.", "And this.", "Queued before.", "Queued after."],
        });
        assert.deepStrictEqual(textsIn(whole), ["Hello."]);
        assert.deepStrictEqual(endsOf(whole), ["completed"]);
        assert.strictEqual(row?.state, "idle");
        assert.strictEqual(row?.turnEnd?.turn, whole.turns[0]?.id);
        assert.deepStrictEqual(handedTo(fixture), []);
        assert.deepStrictEqual(
          [starting, sentInto].map((id) => savedOf(dataFolder, id)),
          [starting, sentInto].map(() => ({ receipts: 1, messages: 1, owed: 0 })),
        );
      }),
  );

  it.effect(
    "is handed over once the queue is released, once, with its own picks, as a new Session Item under an id the Host made",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sentInto, sessionId, starting } = yield* killedBeforeTheFirstMark();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);

        yield* send(client, sessionId, "Now.");
        const whole = yield* untilEnded(client, sessionId, 6);

        const inTheirOrder = ["Now.", "Start.", "And this.", "Queued before.", "Queued after."];
        assert.deepStrictEqual(handedTo(fixture), inTheirOrder);
        assert.deepStrictEqual(textsIn(whole), ["Hello.", ...inTheirOrder]);
        assert.deepStrictEqual(
          fixture.seen.startTurns.map(({ picks }) => picks["model"] ?? null),
          ["big", null, null, null],
        );
        const sentAgain = shownMessages(whole).filter(({ text }) =>
          ["Start.", "And this."].includes(text),
        );
        assert.deepStrictEqual(
          sentAgain.map(({ queuedAs }): string | null => queuedAs),
          [starting, sentInto],
        );
        assert.isFalse(sentAgain.some(({ id }) => id === starting || id === sentInto));
        assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
      }),
  );

  it.effect("is answered from its Receipt when it is sent again, and sent by that to nothing", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId, starting } = yield* killedBeforeTheFirstMark();
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      const before = yield* wholeOf(client, sessionId);

      const again = yield* Effect.exit(
        client.SendMessage({ sessionId, itemId: starting, text: "Start." }),
      );
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(again, Exit.void);
      assert.deepStrictEqual(after, before);
      assert.deepStrictEqual(handedTo(fixture), []);
    }),
  );

  it.effect("waits once however often the Host starts, also where a start broke off", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedBeforeTheFirstMark();
      const leftByTheKill = recoveredOf(dataFolder);
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER break_off BEFORE UPDATE OF end_reason ON turns
                 BEGIN SELECT RAISE(ABORT, 'The start breaks off.'); END`),
      );
      const brokenOff = yield* Effect.exit(Effect.scoped(hostAt(warmAdapterFixture(), dataFolder)));
      const leftByTheStart = recoveredOf(dataFolder);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER break_off"));

      const seen = yield* Effect.forEach([1, 2], () =>
        Effect.gen(function* () {
          const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
          const whole = yield* wholeOf(client, sessionId);
          yield* stopHost;
          return whole;
        }),
      );

      assert.isTrue(Exit.isFailure(brokenOff));
      assert.deepStrictEqual(leftByTheKill, {
        held: [0],
        waiting: ["Queued before.", "Queued after."],
        owed: ["handOver", "handOver"],
      });
      assert.deepStrictEqual(leftByTheStart, leftByTheKill);
      assert.deepStrictEqual(recoveredOf(dataFolder), {
        held: [1],
        waiting: ["Start.", "And this.", "Queued before.", "Queued after."],
        owed: [],
      });
      assert.deepStrictEqual(seen[1], seen[0]);
      assert.deepStrictEqual(seen.map(waitingIn), [
        { held: true, texts: ["Start.", "And this.", "Queued before.", "Queued after."] },
        { held: true, texts: ["Start.", "And this.", "Queued before.", "Queued after."] },
      ]);
    }),
  );

  it.effect("waits in the queue also where an earlier start closed it with its Turn", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedBeforeTheFirstMark();
      inDatabase(dataFolder, (db) =>
        db.exec(`UPDATE session_items SET closing = 'cancelled' WHERE closing IS NULL;
                 UPDATE turns SET end_reason = 'hostStopped', ended_at = started_at
                 WHERE end_reason IS NULL`),
      );

      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(whole), {
        held: true,
        texts: ["Start.", "And this.", "Queued before.", "Queued after."],
      });
      assert.deepStrictEqual(textsIn(whole), ["Hello."]);
      assert.deepStrictEqual(endsOf(whole), ["completed"]);
    }),
  );

  it.effect("keeps its images past the day after which the Host removes unnamed ones", () =>
    Effect.gen(function* () {
      const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill, url } = yield* killableHost(dataFolder, "theNextMessage");
      const images = hostImagesOf({ url, access });
      const [named, unnamed] = [yield* images.store(png), yield* images.store(png)];
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const itemId = newMessageId();
      yield* client.SendMessage({ sessionId, itemId, text: "Look.", images: [named.id] });
      assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
      yield* kill;
      assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
      // The killed Host ran on the real clock, the next one runs on the test's.
      inDatabase(dataFolder, (db) => db.exec("UPDATE stored_files SET stored_at = 0"));
      const isStored = (id: string) => existsSync(join(dataFolder, filesFolderName, id));

      const fixture = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(fixture, dataFolder);
      yield* toMillis(Duration.toMillis("49 hours"));
      yield* untilSeen(again, () => !isStored(unnamed.id));
      yield* send(again, sessionId, "Now.");
      yield* untilEnded(again, sessionId, 3);

      assert.isTrue(isStored(named.id));
      assert.deepStrictEqual(
        fixture.seen.startTurns.map(({ message }) => [
          message.text,
          message.images.map(({ bytes }) => [...bytes]),
        ]),
        [["Look.", [[...png]]]],
      );
    }),
  );
});

const waitsForItsSecond = (dataFolder: string, turn: string) => {
  const snapshots = Schema.encodeSync(Schema.fromJsonString(TurnSnapshots))(
    new TurnSnapshots({ before: new SnapshotTaken({ commit: "0".repeat(40) }), after: null }),
  );
  inDatabase(dataFolder, (db) =>
    db.prepare("UPDATE turns SET snapshots = ? WHERE id = ?").run(snapshots, turn),
  );
};

const openTurnIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    String(db.prepare("SELECT id FROM turns WHERE end_reason IS NULL").get()?.["id"]),
  );

/** The Turns that the Host owes a second Snapshot, once it closed what its last run left. */
const owedASecond = (dataFolder: string) =>
  Effect.gen(function* () {
    const [records, owedWork] = yield* Effect.all([SessionRecords, OwedWork]);
    yield* records.closeLeftOpen({
      secondSnapshots: oweSecondSnapshotsOf(owedWork),
      sessionsToGoOn: Effect.succeed([]),
      continuation: () => Effect.void,
    });
    return inDatabase(dataFolder, (db) =>
      db
        .prepare("SELECT piece ->> '$.turn' AS turn FROM owed_work WHERE kind = 'secondSnapshot'")
        .all()
        .map(({ turn }) => turn),
    );
  }).pipe(
    Effect.provide(servicesOn(warmAdapterFixture().module.harnessAdapter(), dataFolder)),
    Effect.scoped,
  );

/**
 * A Session killed with its Host while its Turn runs, whose message the Harness confirmed: of two sent
 * into it, the Harness Adapter was given the first and has not read it, and the second waits behind.
 */
const killedInATurn = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder);
  const sessionId = yield* newSession(client);
  const starting = yield* send(client, sessionId, worksOnThenReads);
  yield* untilSeen(client, () => knownOf(dataFolder, starting) === "confirmed");
  const inDoubt = yield* send(client, sessionId, "In doubt.");
  yield* untilSeen(client, () => knownOf(dataFolder, inDoubt) === "possibly handed over");
  yield* queue(client, sessionId, "Queued.");
  const neverHanded = yield* send(client, sessionId, "Never handed over.");
  const known = () => [starting, inDoubt, neverHanded].map((id) => knownOf(dataFolder, id));
  const asSetUp = ["confirmed", "possibly handed over", "never handed over"];
  assert.deepStrictEqual(known(), asSetUp);
  yield* kill;
  assert.deepStrictEqual(known(), asSetUp);
  return { dataFolder, sessionId, starting, inDoubt, neverHanded };
});

describe("the messages of a Turn that ran as the Host was killed", { timeout: 60_000 }, () => {
  it.effect(
    "stay in the conversation, confirmed or in doubt, and one with no first mark waits first in the held queue",
    () =>
      Effect.gen(function* () {
        const { dataFolder, inDoubt, sessionId, starting } = yield* killedInATurn();

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
        assert.deepStrictEqual(shownMessages(whole), [
          { id: starting, text: worksOnThenReads, queuedAs: null, closing: "completed" },
          { id: inDoubt, text: "In doubt.", queuedAs: null, closing: "cancelled" },
        ]);
        assert.deepStrictEqual(waitingIn(whole), {
          held: true,
          texts: ["Never handed over.", "Queued."],
        });
      }),
  );

  it.effect(
    "and in doubt goes to nothing: not at the start, nor once the queue is released, nor sent again under its id",
    () =>
      Effect.gen(function* () {
        const { dataFolder, inDoubt, sessionId } = yield* killedInATurn();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        yield* TestClock.adjust("1 minute");
        const atTheStart = handedTo(fixture);

        yield* client.SendMessage({ sessionId, itemId: inDoubt, text: "In doubt." });
        const sentAgain = handedTo(fixture);
        yield* send(client, sessionId, "Now.");
        yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual([atTheStart, sentAgain], [[], []]);
        assert.deepStrictEqual(handedTo(fixture), ["Now.", "Never handed over.", "Queued."]);
        assert.strictEqual(knownOf(dataFolder, inDoubt), "possibly handed over");
      }),
  );

  it.effect("have their Turn get its second Snapshot, which a Turn that never began gets not", () =>
    Effect.gen(function* () {
      const began = yield* killedInATurn();
      const neverBegan = yield* killedBeforeTheFirstMark();
      const turns = [began, neverBegan].map(({ dataFolder }) => {
        const turn = openTurnIn(dataFolder);
        waitsForItsSecond(dataFolder, turn);
        return turn;
      });

      const owed = [
        yield* owedASecond(began.dataFolder),
        yield* owedASecond(neverBegan.dataFolder),
      ];

      assert.deepStrictEqual(owed, [turns.slice(0, 1), []]);
    }),
  );
});

/** Whether the user's stop of the Session's one Turn is saved, and how that Turn ended. */
const savedStopAndEnd = (dataFolder: string) =>
  inDatabase(dataFolder, (db) => ({
    ...db.prepare("SELECT stopping, end_reason FROM turns").get(),
  }));

/**
 * A Session killed with its Host between the save of the user's stop of its Turn and that Turn's end:
 * the message that was to start the Turn and one sent into it wait behind a Git that hangs at the
 * Turn's first Snapshot, on a clock that stands. One message was queued before the one sent into the
 * Turn, and one after it.
 */
const killedAsATurnWasStopped = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const repository = yield* repositoryWithAGitThatHangs("commit-tree");
  yield* repository.hangFromNowOn;
  const { client, kill } = yield* killableHost(dataFolder, "theClock", repository);
  const project = yield* client.ProjectForFolder({ folder: repository.folder });
  const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
  const starting = yield* send(client, sessionId, "Start.");
  yield* untilTheGit(repository, repository.hangs);
  yield* queue(client, sessionId, "Queued before.");
  const sentInto = yield* send(client, sessionId, "And this.");
  yield* queue(client, sessionId, "Queued after.");
  yield* client.StopTurn({ sessionId });
  const saved = () =>
    inDatabase(dataFolder, (db) => ({
      turns: db
        .prepare("SELECT stopping, end_reason FROM turns")
        .all()
        .map((row) => ({ ...row })),
      open: db
        .prepare("SELECT id FROM session_items WHERE closing IS NULL ORDER BY position")
        .all()
        .map(({ id }) => id),
      known: [starting, sentInto].map((id) => knownOf(dataFolder, id)),
    }));
  const asSetUp: ReturnType<typeof saved> = {
    turns: [{ stopping: 1, end_reason: null }],
    open: [starting, sentInto],
    known: ["never handed over", "never handed over"],
  };
  assert.deepStrictEqual(saved(), asSetUp);
  yield* kill;
  assert.deepStrictEqual(saved(), asSetUp);
  yield* repository.endTheHangingGit;
  return { dataFolder, sessionId, starting, sentInto };
});

/**
 * As `killedAsATurnWasStopped`, where "Send now" sent the second of three Queued Messages into the Turn.
 */
const killedAsATurnWithOneSentNowWasStopped = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const repository = yield* repositoryWithAGitThatHangs("commit-tree");
  yield* repository.hangFromNowOn;
  const { client, kill } = yield* killableHost(dataFolder, "theClock", repository);
  const project = yield* client.ProjectForFolder({ folder: repository.folder });
  const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
  yield* send(client, sessionId, "Start.");
  yield* untilTheGit(repository, repository.hangs);
  yield* queue(client, sessionId, "One.");
  const two = yield* queue(client, sessionId, "Two.");
  yield* queue(client, sessionId, "Three.");
  yield* client.SendQueuedNow({ sessionId, messageId: QueuedMessageId.make(two) });
  yield* client.StopTurn({ sessionId });
  const whole = yield* wholeOf(client, sessionId);
  assert.deepStrictEqual(textsIn(whole), ["Start.", "Two."]);
  assert.deepStrictEqual(waitingIn(whole).texts, ["One.", "Three."]);
  const sentInto = shownMessages(whole)[1]?.id ?? assert.fail("Nothing was sent into the Turn.");
  yield* kill;
  assert.strictEqual(knownOf(dataFolder, sentInto), "never handed over");
  assert.deepStrictEqual(savedStopAndEnd(dataFolder), { stopping: 1, end_reason: null });
  yield* repository.endTheHangingGit;
  return { dataFolder, sessionId, sentInto };
});

/**
 * A Session killed with its Host between the save of the user's stop of its Turn and that Turn's end:
 * of two messages sent into the Turn, the Harness Adapter took the first and says nothing of it, nor
 * takes the second or the stop, on a clock that stands. One message was queued between the two.
 */
const killedInAStoppedTurn = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theClock");
  const sessionId = yield* newSession(client);
  const starting = yield* send(client, sessionId, worksOn);
  yield* untilSeen(client, () => knownOf(dataFolder, starting) === "confirmed");
  const inDoubt = yield* send(client, sessionId, takenAtTheGate);
  yield* untilSeen(client, () => knownOf(dataFolder, inDoubt) === "possibly handed over");
  yield* queue(client, sessionId, "Queued.");
  const neverHanded = yield* send(client, sessionId, "Never handed over.");
  yield* client.StopTurn({ sessionId });
  const known = () => [starting, inDoubt, neverHanded].map((id) => knownOf(dataFolder, id));
  const asSetUp = ["confirmed", "possibly handed over", "never handed over"];
  assert.deepStrictEqual(known(), asSetUp);
  yield* kill;
  assert.deepStrictEqual(known(), asSetUp);
  assert.deepStrictEqual(savedStopAndEnd(dataFolder), { stopping: 1, end_reason: null });
  return { dataFolder, sessionId, starting, inDoubt, neverHanded };
});

describe("the messages of a Turn the user had stopped as the Host was killed", () => {
  it.effect(
    "one that Send now had sent into it and was never handed over waits again where it stood in the queue, between those queued before it and after it",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sentInto, sessionId } = yield* killedAsATurnWithOneSentNowWasStopped();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        yield* client.ResumeQueue({ sessionId });
        yield* Effect.promise(() => vi.waitUntil(() => handedTo(fixture).length === 3, 20_000));
        const released = yield* wholeOf(client, sessionId);

        const inTheirOrder = ["One.", "Two.", "Three."];
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: inTheirOrder });
        assert.strictEqual<string | undefined>(whole.queue.messages[1]?.id, sentInto);
        assert.deepStrictEqual(textsIn(whole), ["Start."]);
        assert.deepStrictEqual(handedTo(fixture), inTheirOrder);
        assert.deepStrictEqual(textsIn(released), ["Start.", ...inTheirOrder]);
        assert.deepStrictEqual(waitingIn(released), { held: false, texts: [] });
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "sent into it: one possibly handed over stays in the conversation and goes to nothing again, and one never handed over waits in the held queue and goes out once that is released",
    () =>
      Effect.gen(function* () {
        const { dataFolder, inDoubt, neverHanded, sessionId, starting } =
          yield* killedInAStoppedTurn();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        yield* client.ResumeQueue({ sessionId });
        const released = yield* untilEnded(client, sessionId, 3);

        const inTheTurn: ReturnType<typeof shownMessages> = [
          { id: starting, text: worksOn, queuedAs: null, closing: "completed" },
          { id: inDoubt, text: takenAtTheGate, queuedAs: null, closing: "cancelled" },
        ];
        assert.deepStrictEqual(shownMessages(whole), inTheTurn);
        assert.deepStrictEqual(waitingIn(whole), {
          held: true,
          texts: ["Queued.", "Never handed over."],
        });
        assert.strictEqual<string | undefined>(whole.queue.messages[1]?.id, neverHanded);
        assert.deepStrictEqual(handedTo(fixture), ["Queued.", "Never handed over."]);
        assert.deepStrictEqual(shownMessages(released).slice(0, 2), inTheTurn);
        assert.deepStrictEqual(textsIn(released), [
          worksOn,
          takenAtTheGate,
          "Queued.",
          "Never handed over.",
        ]);
        assert.deepStrictEqual(waitingIn(released), { held: false, texts: [] });
        assert.strictEqual(knownOf(dataFolder, inDoubt), "possibly handed over");
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "never handed over: the one that started it stays with it and goes to nothing, and one sent into it waits in the held queue by when it was sent, once however often the Host starts",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sentInto, sessionId, starting } = yield* killedAsATurnWasStopped();
        const seen = yield* Effect.forEach([1, 2], () =>
          Effect.gen(function* () {
            const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
            const whole = yield* wholeOf(client, sessionId);
            yield* stopHost;
            return whole;
          }),
        );
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);

        yield* send(client, sessionId, "Now.");
        yield* Effect.promise(() => vi.waitUntil(() => handedTo(fixture).length === 4, 20_000));
        const released = yield* wholeOf(client, sessionId);

        const inTheirOrder = ["Queued before.", "And this.", "Queued after."];
        for (const whole of seen) {
          assert.deepStrictEqual(waitingIn(whole), { held: true, texts: inTheirOrder });
          assert.strictEqual<string | undefined>(whole.queue.messages[1]?.id, sentInto);
          assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
          assert.deepStrictEqual(shownMessages(whole), [
            { id: starting, text: "Start.", queuedAs: null, closing: "cancelled" },
          ]);
        }
        assert.deepStrictEqual(seen[1], seen[0]);
        assert.deepStrictEqual(handedTo(fixture), ["Now.", ...inTheirOrder]);
        assert.deepStrictEqual(textsIn(released), ["Start.", "Now.", ...inTheirOrder]);
        assert.deepStrictEqual(waitingIn(released), { held: false, texts: [] });
      }),
    { timeout: 60_000 },
  );
});

/** Leaves the message as one whose first mark was taken back, and that alone was saved of it. */
const takeTheFirstMarkBack = (dataFolder: string, id: SessionItemId) => {
  const { changes } = inDatabase(dataFolder, (db) =>
    db.prepare("UPDATE message_hand_overs SET handing_at = NULL WHERE item_id = ?").run(id),
  );
  assert.strictEqual(changes, 1);
  assert.strictEqual(knownOf(dataFolder, id), "never handed over");
};

/**
 * A Session killed with its Host once its Turn had failed: a message sent into that Turn was given to
 * the Harness Adapter, which said nothing of it, and another, queued before it, waits.
 */
const killedAfterAFailedTurn = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder);
  const sessionId = yield* newSession(client);
  const starting = yield* send(client, sessionId, worksOn);
  yield* untilSeen(client, () => knownOf(dataFolder, starting) === "confirmed");
  yield* queue(client, sessionId, "Queued.");
  const followUp = yield* send(client, sessionId, failsInSilence);
  const failed = yield* untilEnded(client, sessionId, 1);
  assert.deepStrictEqual(endsOf(failed), ["failed"]);
  assert.deepStrictEqual(waitingIn(failed), { held: true, texts: ["Queued."] });
  const known = () => [starting, followUp].map((id) => knownOf(dataFolder, id));
  assert.deepStrictEqual(known(), ["confirmed", "possibly handed over"]);
  yield* kill;
  assert.deepStrictEqual(known(), ["confirmed", "possibly handed over"]);
  return { dataFolder, sessionId, followUp };
});

/**
 * A Session killed with its Host once the user had stopped its Turn: a message sent into that Turn was
 * given to the Harness Adapter, which said nothing of it, and one queued before it and one after wait.
 */
const killedAfterAStoppedTurn = Effect.fnUntraced(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder);
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, worksOn);
  yield* queue(client, sessionId, "Queued before.");
  const followUp = yield* send(client, sessionId, takenInSilence);
  yield* untilSeen(client, () => knownOf(dataFolder, followUp) === "possibly handed over");
  yield* queue(client, sessionId, "Queued after.");
  yield* client.StopTurn({ sessionId });
  const stopped = yield* untilEnded(client, sessionId, 1);
  assert.deepStrictEqual(textsIn(stopped), [worksOn, takenInSilence]);
  assert.deepStrictEqual(waitingIn(stopped), {
    held: true,
    texts: ["Queued before.", "Queued after."],
  });
  yield* kill;
  assert.strictEqual(knownOf(dataFolder, followUp), "possibly handed over");
  assert.deepStrictEqual(savedStopAndEnd(dataFolder), { stopping: 1, end_reason: "interrupted" });
  return { dataFolder, sessionId, followUp };
});

describe("a message sent into a Turn that had ended as the Host was killed", () => {
  it.effect(
    "waits first in the held queue where its first mark was taken back and its return not saved, once however often the Host starts",
    () =>
      Effect.gen(function* () {
        const { dataFolder, followUp, sessionId } = yield* killedAfterAFailedTurn();
        takeTheFirstMarkBack(dataFolder, followUp);

        const seen = yield* Effect.forEach([1, 2], () =>
          Effect.gen(function* () {
            const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
            const whole = yield* wholeOf(client, sessionId);
            yield* stopHost;
            return whole;
          }),
        );
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        yield* send(client, sessionId, "Now.");
        const released = yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual(seen[1], seen[0]);
        assert.deepStrictEqual(seen.map(waitingIn), [
          { held: true, texts: [failsInSilence, "Queued."] },
          { held: true, texts: [failsInSilence, "Queued."] },
        ]);
        assert.deepStrictEqual(seen.map(textsIn), [[worksOn], [worksOn]]);
        assert.deepStrictEqual(seen.map(endsOf), [["failed"], ["failed"]]);
        assert.deepStrictEqual(handedTo(fixture), ["Now.", failsInSilence, "Queued."]);
        assert.deepStrictEqual(textsIn(released), [worksOn, "Now.", failsInSilence, "Queued."]);
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "stays in the conversation where it was possibly handed over",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedAfterAFailedTurn();

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Queued."] });
        assert.deepStrictEqual(textsIn(whole), [worksOn, failsInSilence]);
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "waits behind what was queued before it and ahead of what was queued after where the user had stopped its Turn, and its first mark was taken back and its return not saved",
    () =>
      Effect.gen(function* () {
        const { dataFolder, followUp, sessionId } = yield* killedAfterAStoppedTurn();
        takeTheFirstMarkBack(dataFolder, followUp);

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(waitingIn(whole), {
          held: true,
          texts: ["Queued before.", takenInSilence, "Queued after."],
        });
        assert.strictEqual<string | undefined>(whole.queue.messages[1]?.id, followUp);
        assert.deepStrictEqual(textsIn(whole), [worksOn]);
        assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "waits in its place also behind a later message that no Stop overtook, which goes to the front",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client: before, kill } = yield* killableHost(dataFolder, "theNextMessage");
        const sessionId = yield* newSession(before);
        yield* send(before, sessionId, worksOn);
        const followUp = yield* send(before, sessionId, failsInSilence);
        yield* untilEnded(before, sessionId, 1);
        const starting = yield* send(before, sessionId, "Start.");
        yield* queue(before, sessionId, "Queued.");
        yield* kill;
        assert.strictEqual(knownOf(dataFolder, starting), "never handed over");
        takeTheFirstMarkBack(dataFolder, followUp);
        inDatabase(dataFolder, (db) =>
          db.exec("UPDATE turns SET stopping = 1 WHERE end_reason = 'failed'"),
        );

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(waitingIn(whole), {
          held: true,
          texts: ["Start.", failsInSilence, "Queued."],
        });
        assert.deepStrictEqual(textsIn(whole), [worksOn]);
        assert.deepStrictEqual(endsOf(whole), ["failed"]);
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "stays with its Turn where it started that Turn, which failed and says why",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client: before, kill } = yield* killableHost(dataFolder);
        const sessionId = yield* newSession(before);
        const unread = yield* send(before, sessionId, breaksUnread);
        const failed = yield* untilEnded(before, sessionId, 1);
        assert.strictEqual(knownOf(dataFolder, unread), "never handed over");
        yield* kill;
        assert.strictEqual(knownOf(dataFolder, unread), "never handed over");

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(whole, failed);
        assert.strictEqual(whole.turns[0]?.end?.message, itsWords);
        assert.deepStrictEqual(textsIn(whole), [breaksUnread]);
        assert.deepStrictEqual(whole.queue.messages, []);
      }),
    { timeout: 60_000 },
  );

  it.effect(
    "keeps its first mark where its return to the queue could not be saved with the report that it was never read",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        const followUp = yield* send(client, sessionId, failsInSilence);
        yield* untilEnded(client, sessionId, 1);
        assert.strictEqual(knownOf(dataFolder, followUp), "possibly handed over");
        inDatabase(dataFolder, (db) =>
          db.exec(`CREATE TRIGGER break_off BEFORE INSERT ON queued_messages
                   BEGIN SELECT RAISE(ABORT, 'The save breaks off.'); END`),
        );

        yield* Queue.offer(fixture.control, notRead(followUp, false));
        yield* untilSeen(client, () => fixture.seen.open === 0);
        const known = knownOf(dataFolder, followUp);
        yield* stopHost;
        inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER break_off"));
        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again, sessionId);

        assert.strictEqual(known, "possibly handed over");
        assert.deepStrictEqual(textsIn(whole), [worksOn, failsInSilence]);
        assert.deepStrictEqual(whole.queue.messages, []);
      }),
  );
});

const twoFilesChanged = Schema.encodeSync(Schema.fromJsonString(TurnChanges))(
  new TurnChanges({ files: [], fileCount: 2, added: 3, removed: 1 }),
);

describe("a Turn that never began, before one that changed files", { timeout: 60_000 }, () => {
  it.effect("takes no number in the list of the Turns that changed files", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const {
        client: before,
        kill,
        untilReplacementWaits,
      } = yield* killableHost(dataFolder, "theProcessAtAReplacement");
      const sessionId = yield* newSession(before);
      const unread = yield* send(before, sessionId, breaksUnread);
      yield* untilReplacementWaits;
      assert.strictEqual(knownOf(dataFolder, unread), "never handed over");
      yield* kill;
      assert.strictEqual(knownOf(dataFolder, unread), "never handed over");
      const neverBegan = openTurnIn(dataFolder);

      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      yield* send(client, sessionId, worksOn);
      const [visible] = (yield* untilWhole(client, sessionId, ({ turns }) => turns.length === 1))
        .turns;
      const { changes } = inDatabase(dataFolder, (db) =>
        db.prepare("UPDATE turns SET changes = ?").run(twoFilesChanged),
      );
      const listed = yield* client.OpenChangedTurns({ sessionId }).pipe(Stream.runHead);

      assert.strictEqual(changes, 2);
      assert.notStrictEqual<string | undefined>(visible?.id, neverBegan);
      assert.deepStrictEqual(
        Option.getOrThrow(listed).turns.map(({ id, number }) => ({ id, number })),
        [{ id: visible?.id, number: 1 }],
      );
    }),
  );
});

describe("a Session with nothing open as the Host was killed", { timeout: 60_000 }, () => {
  it.effect("has its queue held and its lost owed work cancelled all the same", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client: before, kill } = yield* killableHost(dataFolder);
      const queueing = yield* newSession(before);
      const owing = yield* newSession(before);
      for (const sessionId of [queueing, owing]) {
        yield* send(before, sessionId, "Hello.");
        yield* untilEnded(before, sessionId, 1);
      }
      yield* kill;
      inDatabase(dataFolder, (db) => {
        db.prepare(
          `INSERT INTO queued_messages (session_id, id, place, text, images, sent_by, picks, plan)
           VALUES (?, ?, 9, 'Queued.', '[]', 'window', '{}', 0)`,
        ).run(queueing, newMessageId());
        db.exec("DELETE FROM owed_work");
        db.prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, 'handOver', ?)").run(
          owing,
          JSON.stringify({ message: newMessageId() }),
        );
      });
      const left = recoveredOf(dataFolder);

      const fixture = warmAdapterFixture();
      yield* hostOfItsOwn(fixture, dataFolder);

      assert.deepStrictEqual(left, { held: [0, 0], waiting: ["Queued."], owed: ["handOver"] });
      assert.deepStrictEqual(recoveredOf(dataFolder), {
        held: [1, 0],
        waiting: ["Queued."],
        owed: [],
      });
      assert.deepStrictEqual(handedTo(fixture), []);
    }),
  );
});

describe("a title owed to the stream that a killed Host had open", () => {
  it.effect(
    "is owed to the conversation's file in the step that sorts its Session out, whole or not at all, and is written there once",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedBeforeTheFirstMark();
        inDatabase(dataFolder, (db) => {
          db.prepare(
            "INSERT INTO owed_work (session_id, kind, piece) VALUES (?, 'nameOnStream', ?)",
          ).run(sessionId, JSON.stringify({ stream: "of-the-killed-host" }));
          db.exec(`UPDATE sessions SET title = 'Renamed.', title_revision = title_revision + 1;
                   CREATE TRIGGER break_off BEFORE INSERT ON owed_work WHEN new.kind = 'nameIntoFile'
                   BEGIN SELECT RAISE(ABORT, 'The start breaks off.'); END`);
        });
        const names = new Array<string>();
        const fixture = warmAdapterFixture(undefined, undefined, {
          namesOnStream: true,
          nameConversation: ({ name }) => Effect.sync(() => void names.push(name)),
        });
        const leftByTheKill = recoveredOf(dataFolder);

        const brokenOff = yield* Effect.exit(Effect.scoped(hostAt(fixture, dataFolder)));
        const leftByTheStart = recoveredOf(dataFolder);
        const namedByThen = [...names];
        inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER break_off"));
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const waiting = waitingIn(yield* wholeOf(client, sessionId));
        yield* untilSeen(client, () => recoveredOf(dataFolder).owed.length === 0);

        assert.isTrue(Exit.isFailure(brokenOff));
        assert.deepStrictEqual(leftByTheKill, {
          held: [0],
          waiting: ["Queued before.", "Queued after."],
          owed: ["handOver", "handOver", "nameOnStream"],
        });
        assert.deepStrictEqual(leftByTheStart, leftByTheKill);
        assert.deepStrictEqual(namedByThen, []);
        assert.deepStrictEqual(waiting, {
          held: true,
          texts: ["Start.", "And this.", "Queued before.", "Queued after."],
        });
        assert.deepStrictEqual(names, ["Renamed."]);
        assert.deepStrictEqual(handedTo(fixture), []);
      }),
    { timeout: 60_000 },
  );
});

/** A port of the loopback address that was free a moment ago. */
const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

const newestChanges = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT newest_change FROM sessions ORDER BY rowid")
      .all()
      .map((row) => Number(row["newest_change"])),
  );

describe("a Client Request that arrives while the Host sorts out its last run", () => {
  it.effect(
    "is carried out only after that is done, in every Session",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client: before, kill } = yield* killableHost(dataFolder);
        const sessions: Array<SessionId> = [];
        const working: Array<SessionItemId> = [];
        for (const text of ["One.", "Two."]) {
          const sessionId = yield* newSession(before);
          const started = yield* send(before, sessionId, worksOn);
          yield* untilSeen(before, () => knownOf(dataFolder, started) === "confirmed");
          yield* queue(before, sessionId, text);
          sessions.push(sessionId);
          working.push(started);
        }
        const known = () => working.map((id) => knownOf(dataFolder, id));
        assert.deepStrictEqual(known(), ["confirmed", "confirmed"]);
        yield* kill;
        assert.deepStrictEqual(known(), ["confirmed", "confirmed"]);
        const left = newestChanges(dataFolder);

        const [port, database, fixture] = [yield* freePort, heldDatabase(), warmAdapterFixture()];
        const starting = yield* Effect.forkScoped(
          hostAt(fixture, dataFolder, database.migrations, port),
        );
        const held = yield* database.hold;
        const sortedOut = () =>
          newestChanges(dataFolder).filter((newest, at) => newest > (left[at] ?? 0)).length;
        for (let step = 0; sortedOut() === 0; step += 1) {
          assert.isBelow(step, 100, "The Host did not begin to sort out its last run.");
          yield* held.letOneThrough;
        }

        const client = yield* connect({ url: `ws://127.0.0.1:${port}${connectionPath}` });
        const [, second = SessionId.make("none")] = sessions;
        const itemId = newMessageId();
        const refused = { times: 0, often: Deferred.makeUnsafe<void>() };
        const sending = yield* client
          .SendMessage({ sessionId: second, itemId, text: "Quick." })
          .pipe(
            Effect.tapError(() =>
              Effect.suspend(() => {
                refused.times += 1;
                return refused.times < 3 ? Effect.void : Deferred.succeed(refused.often, undefined);
              }),
            ),
            Effect.retry(whileConnectionLost),
            TestClock.withLive,
            Effect.forkScoped({ startImmediately: true }),
          );
        yield* Deferred.await(refused.often);
        const meanwhile = {
          sortedOut: sortedOut(),
          answered: sending.pollUnsafe() !== undefined,
          hostTakesClients: starting.pollUnsafe() !== undefined,
          saved: savedOf(dataFolder, itemId),
        };
        yield* held.letGo;
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, second, 3);

        assert.deepStrictEqual(meanwhile, {
          sortedOut: 1,
          answered: false,
          hostTakesClients: false,
          saved: { receipts: 0, messages: 0, owed: 0 },
        });
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "hostStopped"]);
        assert.deepStrictEqual(textsIn(whole), [worksOn, "Quick.", "Two."]);
        assert.deepStrictEqual(handedTo(fixture), ["Quick.", "Two."]);
      }),
    { timeout: 60_000 },
  );
});

const contentOf = (text: string) =>
  JSON.stringify({ _tag: "UserMessage", text, sentBy: "window", images: [] });

describe("a message left by a DM Bench that did not keep what it was sent with", () => {
  it.effect.each([22, 23, 24])(
    "waits with what its Session is set to, and one handed over is left as it was, on data of version %i",
    (version) =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        yield* Effect.scoped(
          hostAt(warmAdapterFixture(), dataFolder, coreMigrations.slice(0, version)),
        );
        const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
        const itemId = newMessageId();
        const [confirmed, inDoubt] = [newMessageId(), newMessageId()];
        inDatabase(dataFolder, (db) =>
          db.exec(`
          INSERT INTO projects (id, folder) VALUES ('a-project', '/Users/someone/code/app');
          INSERT INTO sessions (id, project_id, changed_at) VALUES ('${sessionId}', 'a-project', 1);
          INSERT INTO harness_option_picks (session_id, harness, option, value)
            VALUES ('${sessionId}', 'warm', 'model', 'big');
          INSERT INTO harness_conversations (id, session_id, harness)
            VALUES ('a-conversation', '${sessionId}', 'warm');
          INSERT INTO turns (id, session_id, harness_conversation_id, started_at)
            VALUES ('a-turn', '${sessionId}', 'a-conversation', 1000);
          INSERT INTO turns
              (id, session_id, harness_conversation_id, started_at, ended_at, end_reason)
            VALUES ('before-it', '${sessionId}', 'a-conversation', 500, 600, 'completed');
          INSERT INTO session_items (session_id, id, kind, turn_id, position, closing, content)
            VALUES
              ('${sessionId}', '${confirmed}', 'UserMessage', 'before-it', 0, 'completed',
                '${contentOf("Confirmed.")}'),
              ('${sessionId}', '${inDoubt}', 'UserMessage', 'before-it', 1, 'cancelled',
                '${contentOf("In doubt.")}'),
              ('${sessionId}', '${itemId}', 'UserMessage', 'a-turn', 2, NULL,
                '${contentOf("Hello.")}');
          INSERT INTO message_hand_overs (session_id, item_id, handing_at, confirmed_at)
            VALUES ('${sessionId}', '${confirmed}', 500, 501),
              ('${sessionId}', '${inDoubt}', 502, NULL),
              ('${sessionId}', '${itemId}', NULL, NULL)`),
        );

        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const waiting = yield* wholeOf(client, sessionId);
        yield* send(client, sessionId, "Now.");
        const whole = yield* untilEnded(client, sessionId, 3);
        const sentWith = inDatabase(dataFolder, (db) =>
          [confirmed, inDoubt, itemId].map((id) => ({
            ...db
              .prepare(
                "SELECT handing_at, confirmed_at, picks, plan FROM message_hand_overs WHERE item_id = ?",
              )
              .get(id),
          })),
        );

        assert.deepStrictEqual(sentWith, [
          { handing_at: 500, confirmed_at: 501, picks: null, plan: null },
          { handing_at: 502, confirmed_at: null, picks: null, plan: null },
          { handing_at: null, confirmed_at: null, picks: '{"model":"big"}', plan: 0 },
        ]);
        assert.deepStrictEqual(waitingIn(waiting), { held: true, texts: ["Hello."] });
        assert.deepStrictEqual(textsIn(whole), ["Confirmed.", "In doubt.", "Now.", "Hello."]);
        assert.deepStrictEqual(
          fixture.seen.startTurns.map(({ picks }) => picks),
          [{ model: "big" }],
        );
      }),
  );
});

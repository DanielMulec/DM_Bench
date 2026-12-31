/**
 * What the Host makes of what its last run left, before it takes a Client Request (#106): each message
 * by its two marks (ADR 0025), the Turns left open and the queues. Its last run is killed, by the id
 * its process had from its start.
 */
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { whileConnectionLost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import { connectionPath, SessionId, SnapshotTaken, TurnSnapshots } from "./shapes.ts";
import type { SessionItemId, WholeSession } from "./shapes.ts";
import { coreMigrations } from "./host.ts";
import { OwedWork } from "./owed-work.ts";
import { oweSecondSnapshotsOf } from "./sending/second-snapshots.ts";
import { SessionRecords } from "./session-records.ts";
import { filesFolderName } from "./stored-images.ts";
import { inDatabase, knownOf, newMessageId, savedOf } from "./test-support/client-requests.ts";
import { heldDatabase } from "./test-support/held-database.ts";
import { killableHost } from "./test-support/host-process.ts";
import { servicesOn } from "./test-support/host-services.ts";
import { untilDeclared } from "./test-support/settings.ts";
import {
  access,
  connect,
  endsOf,
  hostAt,
  hostOfItsOwn,
  newSession,
  send,
  throwawayDataFolder,
  toMillis,
  untilEnded,
  untilSeen,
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
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  yield* untilDeclared(client, sessionId);
  yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
  const starting = yield* send(client, sessionId, "Start.");
  yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
  yield* queue(client, sessionId, "Queued before.");
  const sentInto = yield* send(client, sessionId, "And this.");
  yield* queue(client, sessionId, "Queued after.");
  yield* kill;
  return { dataFolder, sessionId, starting, sentInto };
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
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER break_off BEFORE UPDATE OF end_reason ON turns
                 BEGIN SELECT RAISE(ABORT, 'The start breaks off.'); END`),
      );
      const brokenOff = yield* Effect.exit(Effect.scoped(hostAt(warmAdapterFixture(), dataFolder)));
      const leftWaiting = inDatabase(dataFolder, (db) =>
        db
          .prepare("SELECT text FROM queued_messages ORDER BY place")
          .all()
          .map(({ text }) => text),
      );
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
      assert.deepStrictEqual(leftWaiting, ["Queued before.", "Queued after."]);
      assert.deepStrictEqual(seen[1], seen[0]);
      assert.deepStrictEqual(seen.map(waitingIn), [
        { held: true, texts: ["Start.", "And this.", "Queued before.", "Queued after."] },
        { held: true, texts: ["Start.", "And this.", "Queued before.", "Queued after."] },
      ]);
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
      yield* client.SendMessage({
        sessionId,
        itemId: newMessageId(),
        text: "Look.",
        images: [named.id],
      });
      yield* kill;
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
    yield* records.closeLeftOpen(oweSecondSnapshotsOf(owedWork));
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
  yield* kill;
  const known = [starting, inDoubt, neverHanded].map((id) => knownOf(dataFolder, id));
  assert.deepStrictEqual(known, ["confirmed", "possibly handed over", "never handed over"]);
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
        for (const text of ["One.", "Two."]) {
          const sessionId = yield* newSession(before);
          const started = yield* send(before, sessionId, worksOn);
          yield* untilSeen(before, () => knownOf(dataFolder, started) === "confirmed");
          yield* queue(before, sessionId, text);
          sessions.push(sessionId);
        }
        yield* kill;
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

describe("a message left by a DM Bench that did not keep what it was sent with", () => {
  it.effect("waits with what its Session is set to", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const beforeTheQueue = coreMigrations.slice(0, 22);
      yield* Effect.scoped(hostAt(warmAdapterFixture(), dataFolder, beforeTheQueue));
      const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
      const itemId: SessionItemId = newMessageId();
      const content = JSON.stringify({
        _tag: "UserMessage",
        text: "Hello.",
        sentBy: "window",
        images: [],
      });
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
          INSERT INTO session_items (session_id, id, kind, turn_id, position, content)
            VALUES ('${sessionId}', '${itemId}', 'UserMessage', 'a-turn', 0, '${content}');
          INSERT INTO message_hand_overs (session_id, item_id) VALUES ('${sessionId}', '${itemId}')`),
      );

      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      const waiting = yield* wholeOf(client, sessionId);
      yield* send(client, sessionId, "Now.");
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(waitingIn(waiting), { held: true, texts: ["Hello."] });
      assert.deepStrictEqual(textsIn(whole), ["Now.", "Hello."]);
      assert.deepStrictEqual(
        fixture.seen.startTurns.map(({ picks }) => picks),
        [{ model: "big" }],
      );
    }),
  );
});

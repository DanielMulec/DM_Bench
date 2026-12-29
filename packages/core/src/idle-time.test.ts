import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { HostClient } from "./client/connection.ts";
import { databaseFileName } from "./host.ts";
import {
  hostOfItsOwn,
  isOpen,
  newSession,
  send,
  throwawayDataFolder,
  toMillis,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
} from "./test-support/warm-streams.ts";

/** A new Session whose first Turn has ended, its stream left open. */
const idleSession = Effect.fnUntraced(function* (client: HostClient) {
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  return sessionId;
});

/** The clock up to `minutes` and `seconds` after the Host's start, where the Host started at 0. */
const toMinutes = (minutes: number, seconds = 0) =>
  toMillis(Duration.toMillis(Duration.sum(Duration.minutes(minutes), Duration.seconds(seconds))));

/** Runs SQL on the Host's database beside the Host, as something outside DM Bench could. */
const onTheDatabase = (dataFolder: string, statement: string) =>
  Effect.sync(() => {
    const db = new DatabaseSync(join(dataFolder, databaseFileName));
    try {
      db.exec(statement);
    } finally {
      db.close();
    }
  });

describe("the idle time", () => {
  it.effect(
    "set to 15 minutes, keeps an idle stream at the look after 15 minutes and ends it at the look after 20",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(15);
        const atFifteen = yield* isOpen(client, fixture);
        yield* toMinutes(20);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(atFifteen);
      }),
  );

  it.effect(
    "set to never, keeps an idle stream after a day, and a delete and the Host's stop still end one",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        yield* client.ChangeBenchSettings({ idleTime: null });
        const deleted = yield* idleSession(client);

        yield* toMinutes(24 * 60 + 5);
        const afterADay = yield* isOpen(client, fixture);
        yield* client.DeleteSession({ sessionId: deleted });
        const afterTheDelete = fixture.seen.open;
        yield* idleSession(client);
        yield* toMinutes(24 * 60 + 40);
        const beforeTheStop = yield* isOpen(client, fixture);
        yield* stopHost;

        assert.isTrue(afterADay);
        assert.strictEqual(afterTheDelete, 0);
        assert.isTrue(beforeTheStop);
        assert.strictEqual(fixture.seen.open, 0);
      }),
    // A day on the test clock wakes an open stream every 400 milliseconds.
    { timeout: 30_000 },
  );

  it.effect(
    "set shorter while a stream is idle, ends it at the next look at which the new time has passed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(16);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(19, 59);
        const justBefore = yield* isOpen(client, fixture);
        yield* toMinutes(20);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(justBefore);
      }),
  );

  it.effect(
    "set longer while a stream is idle, keeps it past the old time until the look at which the new one has passed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(2);
        yield* client.ChangeBenchSettings({ idleTime: 60 });
        yield* toMinutes(35);
        const pastTheOldTime = yield* isOpen(client, fixture);
        yield* toMinutes(60);
        const atSixty = yield* isOpen(client, fixture);
        yield* toMinutes(65);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(pastTheOldTime);
        assert.isTrue(atSixty);
      }),
  );

  it.effect(
    "set to never while a stream is idle, keeps it; a time set afterwards ends it at the next look at which that time has passed since its last work",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(1);
        yield* client.ChangeBenchSettings({ idleTime: null });
        yield* toMinutes(35);
        const pastThirty = yield* isOpen(client, fixture);
        yield* toMinutes(36);
        yield* client.ChangeBenchSettings({ idleTime: 15 });
        yield* toMinutes(39, 59);
        const beforeTheNextLook = yield* isOpen(client, fixture);
        yield* toMinutes(40);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(pastThirty);
        assert.isTrue(beforeTheNextLook);
      }),
  );

  it.effect(
    "that cannot be read at a look ends no stream then, and the looks after it go on once it can be read again",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        yield* toMinutes(0, 1);
        yield* idleSession(client);

        yield* toMinutes(1);
        yield* onTheDatabase(
          dataFolder,
          "ALTER TABLE bench_settings RENAME TO bench_settings_away",
        );
        yield* toMinutes(35);
        const whileUnreadable = yield* isOpen(client, fixture);
        yield* toMinutes(36);
        yield* onTheDatabase(
          dataFolder,
          "ALTER TABLE bench_settings_away RENAME TO bench_settings",
        );
        yield* toMinutes(39, 59);
        const beforeTheNextLook = yield* isOpen(client, fixture);
        yield* toMinutes(40);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(whileUnreadable);
        assert.isTrue(beforeTheNextLook);
      }),
  );

  it.effect("a look that fails ends nothing, and the looks after it go on", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const dataFolder = yield* throwawayDataFolder;
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      yield* toMinutes(0, 1);
      yield* idleSession(client);

      yield* toMinutes(1);
      yield* onTheDatabase(dataFolder, "ALTER TABLE session_items RENAME TO session_items_away");
      yield* toMinutes(35);
      const whileFailing = yield* isOpen(client, fixture);
      yield* toMinutes(36);
      yield* onTheDatabase(dataFolder, "ALTER TABLE session_items_away RENAME TO session_items");
      yield* toMinutes(39, 59);
      const beforeTheNextLook = yield* isOpen(client, fixture);
      yield* toMinutes(40);
      yield* untilSeen(client, () => fixture.seen.open === 0);

      assert.isTrue(whileFailing);
      assert.isTrue(beforeTheNextLook);
    }),
  );
});

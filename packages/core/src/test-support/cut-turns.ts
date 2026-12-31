import { assert } from "@effect/vitest";
import { Clock, Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";

import type { HostClient } from "../client/connection.ts";
import type { HarnessReport, TurnStart } from "../harness-contract.ts";
import type { HostOptions } from "../host.ts";
import type { SessionId, SessionItemId, StopReason, Turn } from "../shapes.ts";
import { continuationPieces } from "../sending/continuation-pieces.ts";
import { inDatabase, knownOf } from "./client-requests.ts";
import { continuationsOwed, endsWithContinuations, goingOn, isOwed } from "./continuations.ts";
import { killableHost } from "./host-process.ts";
import type { adapterWith } from "./queues.ts";
import {
  breaksUnread,
  hostOfItsOwn,
  newSession,
  notRead,
  send,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./warm-streams.ts";

/** As `hostOfItsOwn`, at the time it is: Hosts in processes of their own ran before on the real clock. */
export const hostNow = (
  fixture: ReturnType<typeof adapterWith>,
  dataFolder: string,
  migrations?: HostOptions["migrations"],
) =>
  TestClock.withLive(Clock.currentTimeMillis).pipe(
    Effect.flatMap(TestClock.setTime),
    Effect.andThen(hostOfItsOwn(fixture, dataFolder, migrations)),
  );

export const isConfirmed = (dataFolder: string, id: SessionItemId) => () =>
  knownOf(dataFolder, id) === "confirmed";

const sessionIn = (client: HostClient, folder: string) =>
  client.ProjectForFolder({ folder }).pipe(
    Effect.flatMap(({ id }) => client.StartSession({ projectId: id })),
    Effect.map(({ id }) => id),
  );

/** Leaves a Turn running in a Session whose conversation the Turn before it began. */
export const leaveRunning = Effect.fnUntraced(function* (
  client: HostClient,
  dataFolder: string,
  text: string = worksOn,
  folder?: string,
) {
  const sessionId = yield* folder === undefined ? newSession(client) : sessionIn(client, folder);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  const running = yield* send(client, sessionId, text);
  if (text !== takenInSilence) {
    yield* untilSeen(client, isConfirmed(dataFolder, running));
  }
  return sessionId;
});

export const killedWhileATurnRuns = Effect.fnUntraced(function* (
  text: string = worksOn,
  folder?: string,
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theClock");
  const sessionId = yield* leaveRunning(client, dataFolder, text, folder);
  yield* kill;
  return { dataFolder, sessionId };
});

export const quitWhileATurnRuns = Effect.fnUntraced(function* (
  text: string = worksOn,
  fixture: ReturnType<typeof adapterWith> = warmAdapterFixture(),
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, stopHost } = yield* hostNow(fixture, dataFolder);
  const sessionId = yield* leaveRunning(client, dataFolder, text);
  yield* stopHost;
  return { dataFolder, sessionId };
});

export const changeSetting = (client: HostClient, on: boolean) =>
  client.ChangeBenchSettings({ continueCutTurns: on });

/** The Session a while after a start in which nothing goes on. */
export const leftAlone = Effect.fnUntraced(function* (dataFolder: string, sessionId: SessionId) {
  const going = goingOn(warmAdapterFixture(), worksOn);
  const { client } = yield* hostNow(going, dataFolder);
  yield* TestClock.adjust("10 minutes");
  const whole = yield* wholeOf(client, sessionId);
  assert.isFalse(isOwed(dataFolder, sessionId));
  return { asked: going.asked.length, ends: endsWithContinuations(whole) };
});

/** Several Sessions, each killed while a Turn of it runs, in the order their Turns were cut. */
export const severalKilled = Effect.fnUntraced(function* (count: number) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill } = yield* killableHost(dataFolder, "theClock");
  const sessions = yield* Effect.forEach(Array.from({ length: count }), () =>
    leaveRunning(client, dataFolder),
  );
  yield* kill;
  return { dataFolder, sessions };
});

/** A Host that waits for the later tries, the first five and as many of the later ones as told over. */
export const waitingForALaterTry = Effect.fnUntraced(function* (
  dataFolder: string,
  sessionId: SessionId,
  laterTries: 0 | 1 = 0,
) {
  const going = goingOn(warmAdapterFixture(), breaksUnread);
  const { client, stopHost } = yield* hostNow(going, dataFolder);
  yield* untilDoneOnTheClock(client, () => going.asked.length === 5);
  yield* untilEnded(client, sessionId, 3);
  if (laterTries === 1) {
    yield* untilDoneOnTheClock(client, () => going.asked.length === 6, "1 second");
    yield* untilEnded(client, sessionId, 4);
  }
  yield* untilSeen(client, () => continuationsOwed(dataFolder, sessionId)[0]?.later === laterTries);
  return { asked: going.asked, client, stopHost };
});

/** A Host whose first try to go on no Harness read: its Turn waits for the next, on a clock that stands. */
export const betweenTwoTries = Effect.fnUntraced(function* (
  dataFolder: string,
  sessionId: SessionId,
) {
  const going = goingOn(warmAdapterFixture(), breaksUnread);
  const { client, stopHost } = yield* hostNow(going, dataFolder);
  const isGoOnUnread = () =>
    inDatabase(dataFolder, (db) =>
      db
        .prepare(
          `SELECT 1 FROM session_items i JOIN message_hand_overs h ON h.item_id = i.id
             JOIN turns t ON t.id = i.turn_id
           WHERE i.kind = 'ContinuationMessage' AND h.handing_at IS NULL AND t.end_reason IS NULL`,
        )
        .all(),
    ).length === 1;
  yield* untilSeen(client, isGoOnUnread);
  const whole = yield* wholeOf(client, sessionId);
  assert.deepStrictEqual(endsWithContinuations(whole).at(-1), "goes on: null");
  return { asked: going.asked, client, stopHost };
});

/**
 * The stand-in, whose first streams, as many as told, do not start until the gate is open: DM Bench's
 * messages to them wait unhanded.
 */
export const waitingAtAGate = (streams = Infinity, as: Parameters<typeof goingOn>[1] = worksOn) => {
  const gate = Deferred.makeUnsafe<void>();
  const fixture = warmAdapterFixture();
  let asked = 0;
  const recordTrust = () =>
    Effect.suspend(() => {
      asked += 1;
      return asked > streams ? Effect.void : Deferred.await(gate);
    });
  const going = goingOn(fixture, as, { recordTrust });
  return { fixture, going, open: Deferred.succeed(gate, undefined) };
};

/** The continuation as it was owed for the cut Turn, before any try of it. */
export const owedFor = (cut: Turn | undefined) =>
  continuationPieces.owes({
    cut: cut?.id ?? assert.fail("No Turn was cut."),
    cutAt: 0,
    tasksEnded: false,
    later: null,
    turn: null,
  }).saved;

export const failedFor =
  (stopReason: StopReason) =>
  (start: TurnStart): ReadonlyArray<HarnessReport> => [
    notRead(start.message.id, true),
    { _tag: "TurnEnded", reason: "failed", message: null, stopReason, usage: null },
  ];

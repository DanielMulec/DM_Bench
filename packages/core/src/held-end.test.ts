import { assert, describe, it } from "@effect/vitest";
import { Effect, Queue, Stream } from "effect";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport } from "./harness-contract.ts";
import { BackgroundTask, SessionItemId } from "./shapes.ts";
import type {
  BackgroundTaskKind,
  ItemClosing,
  ListUpdate,
  SessionId,
  SessionRow,
} from "./shapes.ts";
import { rowOf } from "./test-support/sessions.ts";
import { untilHolds } from "./test-support/waits.ts";
import {
  asksAQuestionInATask,
  backgroundTask,
  connect,
  ended,
  hostOfItsOwn,
  hostWith,
  newSession,
  send,
  subagentsQuestionId,
  throwawayDataFolder,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";

const taskReport = (kind: BackgroundTaskKind, closing: ItemClosing | null): HarnessReport =>
  kind === "subagent"
    ? backgroundTask(closing)
    : {
        _tag: "ItemReported",
        id: SessionItemId.make(`the-${kind}`),
        rawId: null,
        subagent: null,
        content: new BackgroundTask({
          kind,
          title: "Work beside the Turn",
          asked: "work",
          toolCall: null,
          activity: null,
          endLine: null,
          ranForMillis: null,
          startedAt: null,
        }),
        closing,
      };

const untilRow = (
  client: HostClient,
  sessionId: SessionId,
  awaited: string,
  holds: (row: SessionRow) => boolean,
) =>
  Effect.map(
    untilHolds({
      awaited,
      look: rowOf(client, sessionId),
      holds: (row) => row !== undefined && holds(row),
      askedAfterwards: client,
    }),
    (row) => row ?? assert.fail("The list holds no row of the Session."),
  );

const turnEndedWith = Effect.fnUntraced(function* (
  kinds: ReadonlyArray<BackgroundTaskKind>,
  end: HarnessReport = ended("completed"),
) {
  const fixture = warmAdapterFixture();
  const client = yield* connect(yield* hostWith(fixture));
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, worksOn);
  yield* untilTurns(client, sessionId, 1);
  yield* Queue.offerAll(fixture.control, [...kinds.map((kind) => taskReport(kind, null)), end]);
  const whole = yield* untilEnded(client, sessionId, 1);
  assert.lengthOf(
    whole.items.filter(({ closing }) => closing === null),
    kinds.length,
  );
  return { client, fixture, sessionId };
});

const endOf = (row: SessionRow | undefined) => [row?.turnEnd?.reason, row?.turnEnd?.held];

describe("whether a Session's row says that its newest ended Turn's end is held", () => {
  for (const [kind, held] of [
    ["subagent", true],
    ["command", false],
    ["watch", false],
    ["workflowRun", false],
  ] as const) {
    it.effect(`after a Turn of the user's with a ${kind} open: ${held ? "held" : "not held"}`, () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* turnEndedWith([kind]);

        const row = yield* rowOf(client, sessionId);

        assert.deepStrictEqual(endOf(row), ["completed", held]);
        assert.strictEqual(row?.state, "working");
      }),
    );

    it.effect(`after a Wake Turn: held while a ${kind} is open, and not once it has ended`, () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* turnEndedWith([kind]);
        yield* Queue.offerAll(fixture.control, ["startsATurn", "endsItsTurn"]);
        const { turns } = yield* untilEnded(client, sessionId, 2);

        const whileOpen = yield* rowOf(client, sessionId);
        yield* Queue.offer(fixture.control, taskReport(kind, "completed"));
        const afterwards = yield* untilRow(
          client,
          sessionId,
          "the row after the task's end",
          ({ state }) => state === "idle",
        );

        assert.strictEqual(whileOpen?.turnEnd?.turn, turns[1]?.id);
        assert.deepStrictEqual(endOf(whileOpen), ["completed", true]);
        assert.deepStrictEqual(endOf(afterwards), ["completed", false]);
      }),
    );
  }

  it.effect(
    "a message sent into a Wake Turn makes it the user's, which a command does not hold",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* turnEndedWith(["command"]);
        yield* Queue.offer(fixture.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);

        yield* send(client, sessionId, "One thing more.");
        const { turns } = yield* untilEnded(client, sessionId, 2);

        const row = yield* rowOf(client, sessionId);
        assert.isNotNull(turns[1]?.harnessStarted ?? null);
        assert.strictEqual(row?.turnEnd?.turn, turns[1]?.id);
        assert.deepStrictEqual(endOf(row), ["completed", false]);
      }),
  );

  it.effect(
    "a later Turn that runs holds it, also once the subagent has ended, and the row names that Turn from its end on",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* turnEndedWith(["subagent"]);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(fixture.control, taskReport("subagent", "completed"));
        const { turns } = yield* untilWhole(client, sessionId, ({ items }) =>
          items.every(({ closing }) => closing !== null),
        );

        const whileItRuns = yield* rowOf(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 2);
        const afterwards = yield* rowOf(client, sessionId);

        assert.strictEqual(whileItRuns?.turnEnd?.turn, turns[0]?.id);
        assert.deepStrictEqual(endOf(whileItRuns), ["completed", true]);
        assert.strictEqual(afterwards?.turnEnd?.turn, turns[1]?.id);
        assert.deepStrictEqual(endOf(afterwards), ["completed", false]);
      }),
  );

  it.effect(
    "an open Harness Request holds it while it waits for the user, and the subagent still does after the answer",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* turnEndedWith(["subagent"]);

        yield* Queue.offer(fixture.control, "asks");
        const waiting = yield* untilRow(
          client,
          sessionId,
          "a row that waits for the user",
          ({ state }) => state === "waitingForUser",
        );
        yield* Queue.offer(fixture.control, "recordsADenial");
        const answered = yield* untilRow(
          client,
          sessionId,
          "a row that no longer waits for the user",
          ({ state }) => state === "working",
        );

        yield* Queue.offer(fixture.control, taskReport("subagent", "completed"));
        const afterwards = yield* untilRow(
          client,
          sessionId,
          "the row after the subagent's end",
          ({ state }) => state === "idle",
        );

        assert.isNotNull(waiting.openRequest);
        assert.deepStrictEqual(endOf(waiting), ["completed", true]);
        assert.deepStrictEqual(endOf(answered), ["completed", true]);
        assert.deepStrictEqual(endOf(afterwards), ["completed", false]);
      }),
  );

  it.effect("a question that a restart left open alone holds it, until it is closed", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture();
      const before = yield* hostOfItsOwn(fixture, dataFolder);
      const sessionId = yield* newSession(before.client);
      yield* send(before.client, sessionId, asksAQuestionInATask);
      yield* untilWhole(before.client, sessionId, ({ items }) =>
        items.some(({ id }) => id === subagentsQuestionId),
      );
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilEnded(before.client, sessionId, 1);
      yield* before.stopHost;
      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);

      const { items } = yield* wholeOf(client, sessionId);
      const waiting = yield* rowOf(client, sessionId);
      yield* client.StopTurn({ sessionId });
      const closed = yield* untilRow(
        client,
        sessionId,
        "the row after the question",
        ({ state }) => state === "idle",
      );

      assert.deepStrictEqual(
        items.filter(({ closing }) => closing === null).map(({ id }) => id),
        [subagentsQuestionId],
      );
      assert.strictEqual(waiting?.openRequest, subagentsQuestionId);
      assert.deepStrictEqual(endOf(waiting), ["completed", true]);
      assert.deepStrictEqual(endOf(closed), ["completed", false]);
    }),
  );

  for (const reason of ["failed", "interrupted"] as const) {
    it.effect(`the end of a Turn that was ${reason} is never held, with a subagent open`, () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* turnEndedWith(["subagent"], ended(reason));

        assert.deepStrictEqual(endOf(yield* rowOf(client, sessionId)), [reason, false]);
      }),
    );
  }

  it.effect(
    "the end of a Turn that the Host's stop cut is never held, also while a later Turn runs",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const before = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        yield* before.client.ChangeBenchSettings({ continueCutTurns: false });
        const sessionId = yield* newSession(before.client);
        yield* send(before.client, sessionId, worksOn);
        yield* untilTurns(before.client, sessionId, 1);
        yield* before.stopHost;
        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);

        const row = yield* rowOf(client, sessionId);
        assert.strictEqual(row?.state, "working");
        assert.deepStrictEqual(endOf(row), ["hostStopped", false]);
      }),
  );

  it.effect("a release is told to a Client also where nothing else of the row changed", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* turnEndedWith(["subagent", "command"]);
      const told: Array<ListUpdate> = [];
      yield* client.OpenList().pipe(
        Stream.runForEach((update) => Effect.sync(() => told.push(update))),
        Effect.forkScoped,
      );
      yield* untilSeen(client, () => told.length === 1, "the whole list");

      yield* Queue.offer(fixture.control, taskReport("subagent", "completed"));
      yield* untilSeen(client, () => told.length === 2, "a change of the list");

      const change = told[1];
      const row = change?._tag === "SessionRowChanged" ? change.row : undefined;
      assert.strictEqual(row?.id, sessionId);
      assert.strictEqual(row?.state, "working");
      assert.deepStrictEqual(endOf(row), ["completed", false]);
    }),
  );
});

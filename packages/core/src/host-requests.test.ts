import { assert, describe, it } from "@effect/vitest";
import { Effect, Queue } from "effect";

import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  savedOf,
} from "./test-support/client-requests.ts";
import { held, servedRequests, until } from "./test-support/served-requests.ts";
import {
  breaksAndGoesOn,
  neverReadAtFirst,
  stallsThenReads,
  startsATask,
  taskId,
  throwawayDataFolder,
  warmAdapterFixture,
  worksOn,
} from "./test-support/warm-streams.ts";

/** The Host's requests, served on the stand-in below the Core whose stream stays open. */
const servedOnTheStandIn = Effect.gen(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  return { dataFolder, fixture, ...(yield* servedRequests(fixture.module, dataFolder)) };
});

const endsIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT end_reason FROM turns ORDER BY started_at, rowid")
      .all()
      .map((row) => row["end_reason"]),
  );

describe("the answer to a sent message and its hand-over", () => {
  it.effect(
    "a Harness Adapter that is ready gets the message only once the Host's answer is out, with no word of the Client's, while a message sent later to another Session goes ahead",
    () =>
      Effect.gen(function* () {
        const { holdAnswer, dataFolder, fixture, out, send, session } = yield* servedOnTheStandIn;
        const [message, later] = [
          { sessionId: yield* session, itemId: newMessageId(), text: "Hello." },
          { sessionId: yield* session, itemId: newMessageId(), text: "Elsewhere." },
        ];
        const answer = holdAnswer("1");

        yield* send(0, "1", message);
        yield* answer.reached;
        yield* send(0, "2", later);
        yield* until(() => fixture.starts.length > 0);
        const whileHeld = {
          saved: savedOf(dataFolder, message.itemId),
          known: knownOf(dataFolder, message.itemId),
          started: fixture.starts.map(({ message: { id } }) => id),
          out: [...out],
        };
        yield* answer.letGo;
        yield* until(() => fixture.starts.length === 2);

        assert.deepStrictEqual(whileHeld, {
          saved: { receipts: 1, messages: 1, owed: 1 },
          known: "never handed over",
          started: [later.itemId],
          out: [{ client: 0, id: "2", how: "Success" }],
        });
        assert.deepStrictEqual(out.at(-1), { client: 0, id: "1", how: "Success" });
        assert.strictEqual(fixture.starts[1]?.message.id, message.itemId);
      }),
  );

  it.effect(
    "no other request under the message's id lets it go: neither one refused, nor the same one sent again, nor one whose Client is gone",
    () =>
      Effect.gen(function* () {
        const { holdAnswer, dataFolder, disconnect, fixture, out, send, session } =
          yield* servedOnTheStandIn;
        const [message, later] = [
          { sessionId: yield* session, itemId: newMessageId(), text: "Hello." },
          { sessionId: yield* session, itemId: newMessageId(), text: "Elsewhere." },
        ];
        const other = { ...message, text: "Something else." };
        const [answer, unheard] = [holdAnswer("1"), holdAnswer("3")];

        yield* send(0, "1", message);
        yield* answer.reached;
        yield* send(1, "2", other);
        yield* until(() => out.length === 1);
        yield* send(1, "3", other);
        yield* unheard.reached;
        yield* disconnect(1);
        yield* unheard.letGo;
        yield* until(() => out.length === 2);
        yield* send(2, "4", message);
        yield* until(() => out.length === 3);
        yield* send(2, "5", later);
        yield* until(() => fixture.starts.length > 0);
        const whileHeld = {
          known: knownOf(dataFolder, message.itemId),
          started: fixture.starts.map(({ message: { id } }) => id),
          out: [...out],
        };
        yield* answer.letGo;
        yield* until(() => fixture.starts.length === 2);

        assert.deepStrictEqual(whileHeld, {
          known: "never handed over",
          started: [later.itemId],
          out: [
            { client: 1, id: "2", how: "Failure" },
            { client: 1, id: "3", how: "Failure" },
            { client: 2, id: "4", how: "Success" },
            { client: 2, id: "5", how: "Success" },
          ],
        });
        assert.strictEqual(fixture.starts[1]?.message.id, message.itemId);
        assert.strictEqual(fixture.starts[1]?.message.text, message.text);
      }),
  );

  it.effect("the message is handed over also where its Client is gone before the answer", () =>
    Effect.gen(function* () {
      const { holdAnswer, disconnect, fixture, send, session } = yield* servedOnTheStandIn;
      const answer = holdAnswer("1");

      yield* send(0, "1", { sessionId: yield* session, itemId: newMessageId(), text: "Hello." });
      yield* answer.reached;
      yield* disconnect(0);
      yield* answer.letGo;
      yield* until(() => fixture.starts.length === 1);

      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

describe("a message sent into a Turn whose first message is never read, its answer still held", () => {
  it.effect("does not keep the first one from the new stream, and follows it there", () =>
    Effect.gen(function* () {
      const { dataFolder, fixture, holdAnswer, out, send, session } = yield* servedOnTheStandIn;
      const sessionId = yield* session;
      const [first, further] = [newMessageId(), newMessageId()];
      const answer = holdAnswer("2");
      yield* send(0, "1", { sessionId, itemId: first, text: neverReadAtFirst });
      yield* until(() => fixture.starts.length === 1);
      yield* send(0, "2", { sessionId, itemId: further, text: "And this." });
      yield* answer.reached;

      yield* fixture.openTheGate;
      yield* until(() => knownOf(dataFolder, first) === "confirmed");
      const whileHeld = {
        started: fixture.starts.map(({ message: { id } }) => id),
        further: knownOf(dataFolder, further),
        out: out.map(({ id }) => id),
      };
      yield* answer.letGo;
      yield* until(() => endsIn(dataFolder)[0] === "completed");

      assert.deepStrictEqual(whileHeld, {
        started: [first, first],
        further: "never handed over",
        out: ["1"],
      });
      assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
      assert.strictEqual(knownOf(dataFolder, further), "confirmed");
    }),
  );

  it.effect(
    "is not handed to a stream that is only read to its end, once its answer is out, but to the new one",
    () =>
      Effect.gen(function* () {
        const { ask, dataFolder, fixture, holdAnswer, send, session } = yield* servedOnTheStandIn;
        const sessionId = yield* session;
        const [first, further] = [newMessageId(), newMessageId()];
        const [begins, answer] = [holdAnswer("2"), holdAnswer("3")];
        yield* send(0, "1", { sessionId, itemId: newMessageId(), text: startsATask });
        yield* until(() => endsIn(dataFolder)[0] === "completed");
        yield* send(0, "2", { sessionId, itemId: first, text: breaksAndGoesOn });
        yield* begins.reached;
        yield* send(0, "3", { sessionId, itemId: further, text: "And this." });
        yield* answer.reached;
        yield* begins.letGo;
        yield* until(
          () => fixture.seen.emittedReportTags.filter((tag) => tag === "TurnEnded").length === 2,
        );

        yield* answer.letGo;
        yield* ask(0, "4", "StopBackgroundTask", {
          requestId: newRequestId(),
          sessionId,
          itemId: taskId,
        });
        yield* until(() => fixture.seen.inputs.includes("StopTask"));
        const beforeItsEnd = [[...fixture.seen.inputs], knownOf(dataFolder, further)];
        yield* Queue.offer(fixture.control, "ends");
        yield* until(() => endsIn(dataFolder)[1] === "completed");

        assert.deepStrictEqual(beforeItsEnd, [
          [`StartTurn ${breaksAndGoesOn}`, "StopTask"],
          "never handed over",
        ]);
        assert.deepStrictEqual(
          fixture.starts.map(({ message }) => message.text),
          [startsATask, breaksAndGoesOn],
        );
        assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
        assert.strictEqual(knownOf(dataFolder, further), "confirmed");
      }),
  );
});

describe("a stop that comes as a message is handed to an open stream", () => {
  it.effect(
    "and waits from its first mark on takes the message back, which the Harness Adapter was given in one step with the mark and had not taken: it gets neither",
    () =>
      Effect.gen(function* () {
        const { ask, dataFolder, fixture, holding, send, session, stopTaken } =
          yield* servedOnTheStandIn;
        const sessionId = yield* session;
        holding.yielding = "SendMessage";
        yield* send(0, "1", { sessionId, itemId: newMessageId(), text: "Hello." });
        yield* until(() => endsIn(dataFolder)[0] === "completed");
        const mark = held();
        holding.nextMark = mark;
        const itemId = newMessageId();

        yield* send(0, "2", { sessionId, itemId, text: worksOn });
        yield* mark.reached;
        const marked = [knownOf(dataFolder, itemId), [...fixture.seen.inputs]];
        yield* ask(1, "3", "StopTurn", { requestId: newRequestId(), sessionId });
        yield* stopTaken;
        yield* mark.letGo;
        yield* until(() => endsIn(dataFolder)[1] === "interrupted");
        yield* until(() => fixture.seen.open === 0);

        assert.deepStrictEqual(marked, ["possibly handed over", []]);
        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
        assert.strictEqual(fixture.starts.length, 1);
      }),
  );

  it.effect(
    "takes it back before the stream goes on to the stop, also where the stream goes ahead at each step of the stop: the Harness Adapter, which asks for its inputs only then, gets none",
    () =>
      Effect.gen(function* () {
        const { ask, dataFolder, fixture, holding, send, session } = yield* servedOnTheStandIn;
        const sessionId = yield* session;
        const itemId = newMessageId();
        yield* send(0, "1", { sessionId, itemId: newMessageId(), text: stallsThenReads });
        yield* until(() => endsIn(dataFolder)[0] === "completed");
        yield* send(0, "2", { sessionId, itemId, text: worksOn });
        yield* until(() => knownOf(dataFolder, itemId) === "possibly handed over");

        holding.yielding = "StopTurn";
        holding.stopDone = fixture.openTheGate;
        yield* ask(1, "3", "StopTurn", { requestId: newRequestId(), sessionId });
        yield* until(() => endsIn(dataFolder)[1] === "interrupted");
        yield* until(() => fixture.seen.open === 0);

        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
      }),
  );

  for (const [when, whileTheStopHasThePermit] of [
    ["while the stop is carried out", true],
    ["right after the stop, before the stream comes to it", false],
  ] as const) {
    it.effect(
      `takes it back from a Harness Adapter that first asks for it ${when}, with the answer to a message sent into the Turn still held: it gets nothing, and the Turn is interrupted`,
      () =>
        Effect.gen(function* () {
          const { ask, dataFolder, fixture, holdAnswer, holding, send, session } =
            yield* servedOnTheStandIn;
          const sessionId = yield* session;
          const [first, further] = [newMessageId(), newMessageId()];
          const [answer, stop] = [holdAnswer("3"), held()];
          yield* send(0, "1", { sessionId, itemId: newMessageId(), text: stallsThenReads });
          yield* until(() => endsIn(dataFolder)[0] === "completed");
          yield* send(0, "2", { sessionId, itemId: first, text: worksOn });
          yield* until(() => knownOf(dataFolder, first) === "possibly handed over");
          yield* send(0, "3", { sessionId, itemId: further, text: "And this." });
          yield* answer.reached;

          if (whileTheStopHasThePermit) {
            holding.stopCarriedOut = stop.pass;
          } else {
            holding.stopDone = fixture.openTheGate;
          }
          yield* ask(1, "4", "StopTurn", { requestId: newRequestId(), sessionId });
          if (whileTheStopHasThePermit) {
            yield* stop.reached;
            yield* fixture.openTheGate;
            yield* Effect.yieldNow.pipe(Effect.repeat({ times: 100 }));
            yield* stop.letGo;
          }
          yield* until(() => endsIn(dataFolder)[1] === "interrupted");
          yield* until(() => fixture.seen.open === 0);
          yield* answer.letGo;

          assert.deepStrictEqual(fixture.seen.inputs, []);
          assert.deepStrictEqual(
            [first, further].map((id) => knownOf(dataFolder, id)),
            ["never handed over", "never handed over"],
          );
          assert.strictEqual(fixture.starts.length, 1);
        }),
    );
  }
});

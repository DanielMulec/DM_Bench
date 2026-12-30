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
    "and waits from its first mark on finds it with the Harness Adapter, which gets the message and then the stop, each once",
    () =>
      Effect.gen(function* () {
        const { ask, dataFolder, fixture, holding, send, session, stopTaken } =
          yield* servedOnTheStandIn;
        const sessionId = yield* session;
        yield* send(0, "1", { sessionId, itemId: newMessageId(), text: "Hello." });
        yield* until(() => endsIn(dataFolder)[0] === "completed");
        const mark = held();
        holding.nextMark = mark;
        const itemId = newMessageId();

        yield* send(0, "2", { sessionId, itemId, text: worksOn });
        yield* mark.reached;
        const marked = [knownOf(dataFolder, itemId), [...fixture.seen.inputs]];
        const atTheStop = new Array<ReadonlyArray<string>>();
        holding.stopCarriedOut = () => {
          atTheStop.push([...fixture.seen.inputs]);
        };
        yield* ask(1, "3", "StopTurn", { requestId: newRequestId(), sessionId });
        yield* stopTaken;
        yield* mark.letGo;
        yield* until(() => endsIn(dataFolder)[1] === "interrupted");

        assert.deepStrictEqual(marked, ["possibly handed over", []]);
        assert.deepStrictEqual(atTheStop, [[`StartTurn ${worksOn}`]]);
        assert.deepStrictEqual(fixture.seen.inputs, [`StartTurn ${worksOn}`, "StopTurn"]);
        assert.strictEqual(knownOf(dataFolder, itemId), "confirmed");
        assert.strictEqual(fixture.starts.length, 1);
      }),
  );
});

import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Queue } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcMessage } from "effect/rpc";

import { HostIdentity } from "./host-identity.ts";
import { hostHandlers, serveRequests } from "./host-requests.ts";
import type { Receipts } from "./receipts.ts";
import type { SessionRecords } from "./session-records.ts";
import { Access } from "./shapes.ts";
import type { SessionId, SessionItemId } from "./shapes.ts";
import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  savedOf,
} from "./test-support/client-requests.ts";
import { servicesOn, startedSession } from "./test-support/host-services.ts";
import { throwawayDataFolder, warmAdapterFixture, worksOn } from "./test-support/warm-streams.ts";

type Exited = Extract<RpcMessage.FromServerEncoded, { readonly _tag: "Exit" }>;

interface Answered {
  readonly client: number;
  readonly id: string;
  readonly how: Exited["exit"]["_tag"];
}

/** Something under way that a test holds: `reached` once it is there, until it is let go. */
const held = () => {
  const [reached, goesOn] = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
  return {
    pass: Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(goesOn)),
    reached: Deferred.await(reached),
    letGo: Effect.asVoid(Deferred.succeed(goesOn, undefined)),
  };
};
type Held = ReturnType<typeof held>;

/**
 * The Host's requests as it answers them, on connections of three Clients. The answer to each request
 * whose id is in `answersHeld` is held on its way out; `nextMark`, where a test sets it, holds the
 * next hand-over once its first mark is saved, and `stopTaken` is done once a stop is carried out.
 */
const servedRequests = Effect.gen(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  const answersHeld = new Map<string, Held>();
  const holding: { nextMark: Held | null } = { nextMark: null };
  const stopTaken = yield* Deferred.make<void>();
  const out = new Array<Answered>();
  const disconnects = yield* Queue.unbounded<number>();
  let request:
    | ((client: number, message: RpcMessage.FromClientEncoded) => Effect.Effect<void>)
    | undefined;
  const { codecFor } = yield* RpcSerialization.RpcSerialization.pipe(
    Effect.provide(RpcSerialization.layerJson),
  );
  const protocol = yield* RpcServer.Protocol.make((take) => {
    request = take;
    return Effect.succeed({
      disconnects,
      send: (client, answer) =>
        Effect.gen(function* () {
          if (answer._tag === "Exit") {
            const id = String(answer.requestId);
            yield* answersHeld.get(id)?.pass ?? Effect.void;
            out.push({ client, id, how: answer.exit._tag });
          }
        }),
      end: () => Effect.void,
      clientIds: Effect.succeed(new Set([0, 1, 2])),
      initialMessage: Effect.succeedNone,
      supportsAck: true,
      supportsTransferables: false,
      supportsSpanPropagation: true,
      supportsNotifications: true,
      codecFor,
    });
  });
  const records = (service: SessionRecords["Service"]): SessionRecords["Service"] => ({
    ...service,
    markHanding: (sessionId, message) =>
      Effect.tap(service.markHanding(sessionId, message), () =>
        Effect.suspend(() => holding.nextMark?.pass ?? Effect.void),
      ),
  });
  const receipts = (service: Receipts["Service"]): Receipts["Service"] => ({
    once: (asked, carryOut) =>
      service.once(asked, (keep, holdId) =>
        Effect.andThen(
          asked.kind.name === "StopTurn" ? Deferred.succeed(stopTaken, undefined) : Effect.void,
          carryOut(keep, holdId),
        ),
      ),
  });
  const services = yield* Layer.build(
    Layer.merge(
      hostHandlers,
      Layer.succeed(Access)((effect) => effect),
    ).pipe(
      Layer.provide(HostIdentity.layer),
      Layer.provideMerge(
        servicesOn(fixture.module.harnessAdapter(), dataFolder, { receipts, records }),
      ),
    ),
  );
  yield* serveRequests.pipe(
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.provideContext(services),
    Effect.forkScoped,
  );
  const ask = (client: number, id: string, tag: string, payload: unknown) =>
    Effect.suspend(
      () =>
        request?.(client, { _tag: "Request", id, tag, payload, headers: [] }) ??
        assert.fail("The Host serves no requests yet."),
    );
  return {
    answersHeld,
    ask,
    dataFolder,
    disconnect: (client: number) => Queue.offer(disconnects, client),
    fixture,
    holding,
    out,
    send: (
      client: number,
      id: string,
      message: { sessionId: SessionId; itemId: SessionItemId; text: string },
    ) => ask(client, id, "SendMessage", message),
    session: startedSession.pipe(Effect.provideContext(services)),
    stopTaken: Deferred.await(stopTaken),
  };
});

const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let step = 0; !done(); step += 1) {
    if (step === 10_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* Effect.yieldNow;
  }
});

const answerHeld = (answersHeld: Map<string, Held>, id: string) => {
  const answer = held();
  answersHeld.set(id, answer);
  return answer;
};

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
        const { answersHeld, dataFolder, fixture, out, send, session } = yield* servedRequests;
        const [message, later] = [
          { sessionId: yield* session, itemId: newMessageId(), text: "Hello." },
          { sessionId: yield* session, itemId: newMessageId(), text: "Elsewhere." },
        ];
        const answer = answerHeld(answersHeld, "1");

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
        const { answersHeld, dataFolder, disconnect, fixture, out, send, session } =
          yield* servedRequests;
        const [message, later] = [
          { sessionId: yield* session, itemId: newMessageId(), text: "Hello." },
          { sessionId: yield* session, itemId: newMessageId(), text: "Elsewhere." },
        ];
        const other = { ...message, text: "Something else." };
        const [answer, unheard] = [answerHeld(answersHeld, "1"), answerHeld(answersHeld, "3")];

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
      const { answersHeld, disconnect, fixture, send, session } = yield* servedRequests;
      const answer = answerHeld(answersHeld, "1");

      yield* send(0, "1", { sessionId: yield* session, itemId: newMessageId(), text: "Hello." });
      yield* answer.reached;
      yield* disconnect(0);
      yield* answer.letGo;
      yield* until(() => fixture.starts.length === 1);

      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

describe("a stop that comes as a message is handed to an open stream", () => {
  it.effect(
    "and waits from its first mark on finds it with the Harness Adapter, which gets the message and then the stop, each once",
    () =>
      Effect.gen(function* () {
        const { ask, dataFolder, fixture, holding, send, session, stopTaken } =
          yield* servedRequests;
        const sessionId = yield* session;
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

        assert.deepStrictEqual(marked, ["possibly handed over", []]);
        assert.deepStrictEqual(fixture.seen.inputs, [`StartTurn ${worksOn}`, "StopTurn"]);
        assert.strictEqual(knownOf(dataFolder, itemId), "confirmed");
        assert.strictEqual(fixture.starts.length, 1);
      }),
  );
});

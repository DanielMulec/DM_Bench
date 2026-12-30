import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Queue } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcMessage } from "effect/rpc";

import { HostIdentity } from "./host-identity.ts";
import { hostHandlers, serveRequests } from "./host-requests.ts";
import { Access } from "./shapes.ts";
import type { SessionId, SessionItemId } from "./shapes.ts";
import { knownOf, newMessageId, savedOf } from "./test-support/client-requests.ts";
import { servicesOn, startedSession } from "./test-support/host-services.ts";
import { throwawayDataFolder, warmAdapterFixture } from "./test-support/warm-streams.ts";

type Answered = Extract<RpcMessage.FromServerEncoded, { readonly _tag: "Exit" }>;

/**
 * The Host's requests as it answers them, on a connection of one Client whose answers the test
 * holds on their way out: `held` is done once one is there, and it goes out when `letOut` is run.
 */
const heldAnswers = Effect.gen(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  const held = yield* Deferred.make<void>();
  const letOut = yield* Deferred.make<void>();
  const out = new Array<Answered>();
  const disconnects = yield* Queue.unbounded<number>();
  let request: ((message: RpcMessage.FromClientEncoded) => Effect.Effect<void>) | undefined;
  const { codecFor } = yield* RpcSerialization.RpcSerialization.pipe(
    Effect.provide(RpcSerialization.layerJson),
  );
  const protocol = yield* RpcServer.Protocol.make((take) => {
    request = (message) => take(0, message);
    return Effect.succeed({
      disconnects,
      send: (_client, answer) =>
        answer._tag === "Exit"
          ? Deferred.succeed(held, undefined).pipe(
              Effect.andThen(Deferred.await(letOut)),
              Effect.andThen(Effect.sync(() => out.push(answer))),
              Effect.asVoid,
            )
          : Effect.void,
      end: () => Effect.void,
      clientIds: Effect.succeed(new Set([0])),
      initialMessage: Effect.succeedNone,
      supportsAck: true,
      supportsTransferables: false,
      supportsSpanPropagation: true,
      supportsNotifications: true,
      codecFor,
    });
  });
  const services = yield* Layer.build(
    Layer.merge(
      hostHandlers,
      Layer.succeed(Access)((effect) => effect),
    ).pipe(
      Layer.provide(HostIdentity.layer),
      Layer.provideMerge(servicesOn(fixture.module.harnessAdapter(), dataFolder)),
    ),
  );
  yield* serveRequests.pipe(
    Effect.provideService(RpcServer.Protocol, protocol),
    Effect.provideContext(services),
    Effect.forkScoped,
  );
  const sessionId = yield* startedSession.pipe(Effect.provideContext(services));
  const send = (itemId: SessionItemId) =>
    Effect.suspend(() => request?.(sendMessage(sessionId, itemId)) ?? Effect.void);
  return {
    dataFolder,
    disconnect: Queue.offer(disconnects, 0),
    fixture,
    held: Deferred.await(held),
    letOut: Deferred.succeed(letOut, undefined),
    out,
    send,
  };
});

const sendMessage = (
  sessionId: SessionId,
  itemId: SessionItemId,
): RpcMessage.FromClientEncoded => ({
  _tag: "Request",
  id: "1",
  tag: "SendMessage",
  payload: { sessionId, itemId, text: "Hello." },
  headers: [],
});

const steps = Effect.forEach(Array.from({ length: 2000 }), () => Effect.yieldNow, {
  discard: true,
});

const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let step = 0; !done(); step += 1) {
    if (step === 10_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* Effect.yieldNow;
  }
});

describe("the answer to a sent message and its hand-over", () => {
  it.effect(
    "a Harness Adapter that is ready gets the message only once the Host's answer is out, with no word of the Client's",
    () =>
      Effect.gen(function* () {
        const { dataFolder, fixture, held, letOut, out, send } = yield* heldAnswers;
        const sent = newMessageId();

        yield* send(sent);
        yield* held;
        yield* steps;
        const whileHeld = {
          saved: savedOf(dataFolder, sent),
          known: knownOf(dataFolder, sent),
          starts: fixture.starts.length,
          out: out.length,
        };
        yield* letOut;
        yield* until(() => fixture.starts.length === 1);

        assert.deepStrictEqual(whileHeld, {
          saved: { receipts: 1, messages: 1, owed: 1 },
          known: "never handed over",
          starts: 0,
          out: 0,
        });
        assert.deepStrictEqual(
          out.map(({ exit }) => exit._tag),
          ["Success"],
        );
        assert.strictEqual(fixture.starts[0]?.message.id, sent);
      }),
  );

  it.effect("the message is handed over also where its Client is gone before the answer", () =>
    Effect.gen(function* () {
      const { disconnect, fixture, held, letOut, send } = yield* heldAnswers;

      yield* send(newMessageId());
      yield* held;
      yield* disconnect;
      yield* letOut;
      yield* until(() => fixture.starts.length === 1);

      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

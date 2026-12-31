import { assert } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Option, Queue, Scheduler, Stream } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcMessage } from "effect/rpc";

import type { HostModule } from "../host.ts";
import { HostIdentity } from "../host-identity.ts";
import { hostHandlers, serveRequests } from "../host-requests.ts";
import type { Receipts } from "../receipts.ts";
import { SessionRecords } from "../session-records.ts";
import { Access } from "../shapes.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { servicesOn, startedSession } from "./host-services.ts";
import type { Around } from "./host-services.ts";

type Exited = Extract<RpcMessage.FromServerEncoded, { readonly _tag: "Exit" }>;

interface Answered {
  readonly client: number;
  readonly id: string;
  readonly how: Exited["exit"]["_tag"];
}

/** Something under way that a test holds: `reached` once it is there, until it is let go. */
export const held = () => {
  const [reached, goesOn] = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
  return {
    pass: Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(goesOn)),
    reached: Deferred.await(reached),
    letGo: Effect.asVoid(Deferred.succeed(goesOn, undefined)),
  };
};
type Held = ReturnType<typeof held>;

/** What a test sets to hold or watch a step of the Host's. */
interface Holding {
  /** Holds each hand-over once its first mark is saved; null for none. */
  nextMark: Held | null;
  /** Runs as a stop has the permit of `taking`, before anything else is done under it. */
  stopCarriedOut: Effect.Effect<unknown>;
  /** Runs once a stop is carried out and has given the permit back, before its answer. */
  stopDone: Effect.Effect<unknown>;
  /**
   * The requests that, with the streams they open, let every other fiber go ahead at each step, as
   * Effect lets them at any one: steps that are to be one then show where they are not.
   */
  yielding: "SendMessage" | "StopTurn" | null;
}

/**
 * The requests of a Host on the Data Folder as it answers them, its Slot filled by `module`, on
 * connections of three Clients. `holdAnswer` holds the answer to the request of that id on its way out.
 */
export const servedRequests = Effect.fnUntraced(function* (
  module: HostModule,
  dataFolder: string,
  around: Omit<Around, "receipts"> = {},
) {
  const answersHeld = new Map<string, Held>();
  const holding: Holding = {
    nextMark: null,
    stopCarriedOut: Effect.void,
    stopDone: Effect.void,
    yielding: null,
  };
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
  const records = (asSaved: SessionRecords["Service"]): SessionRecords["Service"] => {
    const service = around.records?.(asSaved) ?? asSaved;
    return {
      ...service,
      markHanding: (sessionId, message) =>
        Effect.tap(service.markHanding(sessionId, message), () =>
          Effect.suspend(() => holding.nextMark?.pass ?? Effect.void),
        ),
    };
  };
  const receipts = (service: Receipts["Service"]): Receipts["Service"] => ({
    once: (asked, carryOut) =>
      service.once(asked, (keep, holdId) =>
        Effect.suspend(() => {
          const { name } = asked.kind;
          const carriedOut =
            name === "StopTurn"
              ? Deferred.succeed(stopTaken, undefined).pipe(
                  Effect.andThen(
                    carryOut(
                      (...kept) => Effect.andThen(holding.stopCarriedOut, keep(...kept)),
                      holdId,
                    ),
                  ),
                  Effect.tap(() => holding.stopDone),
                )
              : carryOut(keep, holdId);
          return name === holding.yielding
            ? Effect.provideService(carriedOut, Scheduler.MaxOpsBeforeYield, 1)
            : carriedOut;
        }),
      ),
  });
  const adapter =
    module.harnessAdapter?.({
      environmentMark: () => ({ capturesBegun: 0 }),
      refreshEnvironment: () => Effect.void,
    }) ?? assert.fail("The Module has no Harness Adapter.");
  const services = yield* Layer.build(
    Layer.merge(
      hostHandlers,
      Layer.succeed(Access)((effect) => effect),
    ).pipe(
      Layer.provide(HostIdentity.layer),
      Layer.provideMerge(servicesOn(adapter, dataFolder, { ...around, receipts, records })),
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
    ask,
    disconnect: (client: number) => Queue.offer(disconnects, client),
    holdAnswer: (id: string) => {
      const answer = held();
      answersHeld.set(id, answer);
      return answer;
    },
    holding,
    out,
    send: (
      client: number,
      id: string,
      message: { sessionId: SessionId; itemId: SessionItemId; text: string },
    ) => ask(client, id, "SendMessage", message),
    session: startedSession.pipe(Effect.provideContext(services)),
    whole: (sessionId: SessionId) =>
      Context.get(services, SessionRecords)
        .open(sessionId)
        .pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.map((update) =>
            update._tag === "WholeSession" ? update : assert.fail(update._tag),
          ),
        ),
    stopTaken: Deferred.await(stopTaken),
  };
});

export const until = Effect.fnUntraced(function* (done: () => boolean) {
  for (let step = 0; !done(); step += 1) {
    if (step === 10_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* Effect.yieldNow;
  }
});

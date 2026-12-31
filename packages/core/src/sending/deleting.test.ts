import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, FiberSet, Layer, Schema, Semaphore } from "effect";

import { BenchSettingsStore } from "../bench-settings.ts";
import { HarnessSlot } from "../harness-slot.ts";
import { OwedWork } from "../owed-work.ts";
import { owedWorkKind } from "../owed-work/kinds.ts";
import { Projects } from "../projects.ts";
import { Receipts } from "../receipts.ts";
import { SessionRecords } from "../session-records.ts";
import { Settings } from "../settings.ts";
import type { SessionId } from "../shapes.ts";
import { Snapshots } from "../snapshots.ts";
import { StoredImages } from "../stored-images.ts";
import { newMessageId, newRequestId } from "../test-support/client-requests.ts";
import { servicesUnderSending, startedSession } from "../test-support/host-services.ts";
import { until } from "../test-support/served-requests.ts";
import { throwawayDataFolder, warmAdapterFixture } from "../test-support/warm-streams.ts";
import { deleteSession, removingLeftovers } from "./deleting.ts";
import { handingOver, handOverNext, oweHandOver } from "./hand-over.ts";
import { owedMessage } from "./owed-message.ts";
import { makeSendLane } from "./send-lane.ts";
import { makeStartPlaces } from "./start-places.ts";
import type { SendingState } from "./state.ts";

/** Work of a Session's under way that never ends, behind which the rest of its list waits. */
const olderWork = () => {
  const begun = new Set<SessionId>();
  const kind = owedWorkKind({
    name: "olderWork",
    atHostStart: "cancelled",
    piece: Schema.Struct({}),
    carryOut: (sessionId) =>
      Effect.andThen(
        Effect.sync(() => begun.add(sessionId)),
        Effect.never,
      ),
  });
  return { begun, kind };
};

/** What Sending holds in memory, with no stream open. */
const sendingState = Effect.gen(function* () {
  const taking = yield* Semaphore.make(1);
  const owedMessages: SendingState["owedMessages"] = new Map();
  const owedWork = yield* OwedWork;
  const state: SendingState = {
    slot: yield* HarnessSlot,
    projects: yield* Projects,
    receipts: yield* Receipts,
    records: yield* SessionRecords,
    settings: yield* Settings,
    benchSettings: yield* BenchSettingsStore,
    snapshots: yield* Snapshots,
    images: yield* StoredImages,
    owedWork,
    handingOver: handingOver({ owedMessages, taking }, owedWork),
    owedMessages,
    running: yield* FiberSet.make<unknown, unknown>(),
    taking,
    inSendLane: makeSendLane(),
    streams: new Map(),
    holding: new Map(),
    waitingForTheFile: new Set(),
    namings: new Map(),
    titleCalls: new Map(),
    secondSnapshots: new Map(),
    deletions: new Map(),
    startPlaces: makeStartPlaces(1),
    hostStops: false,
  };
  return state;
});

describe("a deleted Session", () => {
  it.effect(
    "leaves no message in memory whose hand-over still waited behind older work, and the messages of other Sessions stay",
    () =>
      Effect.gen(function* () {
        const older = olderWork();
        const services = yield* Layer.build(
          servicesUnderSending(
            warmAdapterFixture().module.harnessAdapter(),
            yield* throwawayDataFolder,
            { owedWork: [older.kind] },
          ),
        );
        yield* Effect.gen(function* () {
          const state = yield* sendingState;
          const handOversBegun = new Array<SessionId>();
          yield* state.owedWork.add(removingLeftovers(state));
          yield* state.owedWork.add({
            ...state.handingOver,
            carryOut: (sessionId, saved, isLastTry) =>
              Effect.andThen(
                Effect.sync(() => handOversBegun.push(sessionId)),
                state.handingOver.carryOut(sessionId, saved, isLastTry),
              ),
          });
          const owing = Effect.gen(function* () {
            const sessionId = yield* startedSession;
            const owed = owedMessage(
              { id: newMessageId(), text: "Hello.", images: [] },
              Deferred.makeUnsafe(),
            );
            yield* state.owedWork.owe(sessionId, older.kind.owes({}));
            yield* oweHandOver(state, sessionId, owed.message.id);
            yield* handOverNext(state, sessionId, owed);
            yield* until(() => older.begun.has(sessionId));
            return { sessionId, message: owed.message.id };
          });
          const [deleted, other] = [yield* owing, yield* owing];
          const owedBefore = [...state.owedMessages.keys()];

          yield* deleteSession(state, {
            requestId: newRequestId(),
            sessionId: deleted.sessionId,
          });

          assert.deepStrictEqual(owedBefore, [deleted.sessionId, other.sessionId]);
          assert.deepStrictEqual(handOversBegun, []);
          assert.deepStrictEqual([...state.owedMessages.keys()], [other.sessionId]);
          assert.deepStrictEqual(
            [...(state.owedMessages.get(other.sessionId)?.keys() ?? [])],
            [other.message],
          );
        }).pipe(Effect.provideContext(services));
      }),
  );
});

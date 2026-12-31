import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Queue, Semaphore } from "effect";
import { join } from "node:path";

import { Database } from "../database/database.ts";
import { coreMigrations, databaseFileName } from "../host.ts";
import { OwedWork } from "../owed-work.ts";
import { Projects } from "../projects.ts";
import { Receipts } from "../receipts.ts";
import { inDatabase, newMessageId } from "../test-support/client-requests.ts";
import { startedSession } from "../test-support/host-services.ts";
import { throwawayDataFolder } from "../test-support/warm-streams.ts";
import { handingOver } from "./hand-over.ts";
import { leaveTheList, owedAnew, owedMessage } from "./owed-message.ts";
import type { SessionItemId } from "../shapes.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { SendingState } from "./state.ts";

/** A message whose answer is held until `answerOut` is run. */
const sent = () => {
  const isOut = Deferred.makeUnsafe<void>();
  return {
    owed: owedMessage({ id: newMessageId(), text: "Hello.", images: [] }, isOut),
    answerOut: Deferred.succeed(isOut, undefined),
  };
};

const owedIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) => db.prepare("SELECT piece FROM owed_work").all().length);

const letGo = (owed: ReadonlyArray<OwedMessage>) => owed.map(({ go }) => Deferred.isDoneUnsafe(go));

/**
 * The list of a Session's hand-overs with its worker. `begun` gets each piece the worker begins with,
 * and `looked` something each time it looks, under the permit of `taking`, what heads the list.
 */
const handOvers = Effect.gen(function* () {
  const dataFolder = yield* throwawayDataFolder;
  const services = yield* Layer.build(
    OwedWork.layer([], 0).pipe(
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(Receipts.layer),
      Layer.provideMerge(Database.layer(join(dataFolder, databaseFileName), coreMigrations)),
    ),
  );
  return yield* Effect.gen(function* () {
    const owedWork = yield* OwedWork;
    const sessionId = yield* startedSession;
    const taking = yield* Semaphore.make(1);
    const begun = yield* Queue.unbounded<string>();
    const looked = yield* Queue.unbounded<void>();
    const owedMessages: SendingState["owedMessages"] = new Map();
    const ofSession = new Map<SessionItemId, OwedMessage>();
    owedMessages.set(sessionId, ofSession);
    const kind = handingOver(
      { owedMessages, taking },
      {
        ...owedWork,
        isNext: (session, piece) =>
          Effect.tap(owedWork.isNext(session, piece), () => Queue.offer(looked, undefined)),
      },
    );
    yield* owedWork.add({
      ...kind,
      carryOut: (session, saved, isLastTry) =>
        Effect.andThen(Queue.offer(begun, saved), kind.carryOut(session, saved, isLastTry)),
    });
    const pieceOf = ({ message }: OwedMessage) => kind.owes({ message: message.id });
    return {
      begun: Queue.take(begun),
      looked: Queue.take(looked),
      owe: (owed: OwedMessage) =>
        Effect.gen(function* () {
          ofSession.set(owed.message.id, owed);
          yield* owedWork.owe(sessionId, pieceOf(owed));
          yield* owedWork.wake(sessionId);
        }),
      /** As a Turn that goes on on a new stream does, under the permit of `taking`. */
      oweAnew: (again: ReadonlyArray<OwedMessage>, before: ReadonlyArray<OwedMessage>) =>
        Effect.gen(function* () {
          for (const owed of again) {
            yield* owedWork.oweAnew(sessionId, pieceOf(owed));
            ofSession.set(owed.message.id, owed);
          }
          leaveTheList(before);
        }),
      ofSession,
      owedMessages,
      /** As a delete does, which removes the Session's list with it. */
      removeTheList: Effect.gen(function* () {
        inDatabase(dataFolder, (db) => db.exec("DELETE FROM owed_work"));
        yield* owedWork.endRemoved(sessionId);
      }),
      pieceOf: (owed: OwedMessage) => pieceOf(owed).saved,
      taking,
      untilNothingIsOwed: Effect.gen(function* () {
        for (let asked = 0; owedIn(dataFolder) > 0; asked += 1) {
          if (asked === 10_000) {
            return assert.fail("The list still holds a hand-over.");
          }
          yield* Effect.yieldNow;
        }
      }),
    };
  }).pipe(Effect.provideContext(services));
});

describe("the hand-overs of a Session's messages", () => {
  for (const [what, replaced] of [
    ["forgets its message", false],
    ["leaves the message that was owed in its place meanwhile", true],
  ] as const) {
    it.effect(`one cut because its Session was deleted ${what}`, () =>
      Effect.gen(function* () {
        const { looked, ofSession, owe, removeTheList } = yield* handOvers;
        const { owed } = sent();
        yield* owe(owed);
        yield* looked;
        const before = ofSession.get(owed.message.id);
        const again = owedAnew(owed);
        if (replaced) {
          ofSession.set(owed.message.id, again);
        }

        yield* removeTheList;
        yield* Effect.forEach(Array.from({ length: 100 }), () => Effect.yieldNow);

        assert.strictEqual(before, owed);
        assert.strictEqual(ofSession.get(owed.message.id), replaced ? again : undefined);
        assert.isFalse(Deferred.isDoneUnsafe(owed.go));
      }),
    );
  }

  it.effect(
    "are owed anew in their order also where the list had begun with the second of them, which then waits for the first",
    () =>
      Effect.gen(function* () {
        const { begun, oweAnew, owe, owedMessages, pieceOf, taking, untilNothingIsOwed } =
          yield* handOvers;
        const [first, second] = [sent(), sent()];
        yield* Effect.all([first.answerOut, second.answerOut]);
        const again = [owedAnew(first.owed), owedAnew(second.owed)] as const;

        const begunFirst = yield* taking.withPermit(
          Effect.gen(function* () {
            yield* owe(second.owed);
            const saved = yield* begun;
            yield* oweAnew(again, [second.owed]);
            return saved;
          }),
        );
        yield* Deferred.await(again[0].go);
        const atFirst = letGo(again);
        leaveTheList([again[0]]);
        yield* Deferred.await(again[1].go);
        leaveTheList([again[1]]);
        yield* untilNothingIsOwed;

        assert.strictEqual(begunFirst, pieceOf(second.owed));
        assert.deepStrictEqual(atFirst, [true, false]);
        assert.isFalse(Deferred.isDoneUnsafe(second.owed.go));
        assert.strictEqual(owedMessages.size, 0);
      }),
  );

  it.effect(
    "are owed anew in their order also while the list waits for the answer to the second of them, which the first does not wait for",
    () =>
      Effect.gen(function* () {
        const { looked, oweAnew, owe, taking, untilNothingIsOwed } = yield* handOvers;
        const [first, second] = [sent(), sent()];
        yield* first.answerOut;
        const again = [owedAnew(first.owed), owedAnew(second.owed)] as const;

        yield* owe(second.owed);
        yield* looked;
        yield* taking.withPermit(oweAnew(again, [second.owed]));
        yield* Deferred.await(again[0].go);
        const atFirst = letGo([...again, second.owed]);
        leaveTheList([again[0]]);
        yield* second.answerOut;
        yield* Deferred.await(again[1].go);
        leaveTheList([again[1]]);
        yield* untilNothingIsOwed;

        assert.deepStrictEqual(atFirst, [true, false, false]);
        assert.isFalse(Deferred.isDoneUnsafe(second.owed.go));
      }),
  );
});

import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Semaphore } from "effect";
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
import { owedAnew, owedMessage } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";
import type { SendingState } from "./state.ts";

const steps = Effect.forEach(Array.from({ length: 2000 }), () => Effect.yieldNow, {
  discard: true,
});

const answered = () => {
  const owed = owedMessage({ id: newMessageId(), text: "Hello.", images: [] });
  Deferred.doneUnsafe(owed.answered, Effect.void);
  return owed;
};

const letGo = (owed: ReadonlyArray<OwedMessage>) => owed.map(({ go }) => Deferred.isDoneUnsafe(go));

describe("the hand-overs of a Session's messages", () => {
  it.effect(
    "are owed anew in their order also where the list had begun with the second of them, which then waits for the first",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const services = yield* Layer.build(
          OwedWork.layer([]).pipe(
            Layer.provideMerge(Projects.layer),
            Layer.provideMerge(Receipts.layer),
            Layer.provideMerge(Database.layer(join(dataFolder, databaseFileName), coreMigrations)),
          ),
        );
        yield* Effect.gen(function* () {
          const owedWork = yield* OwedWork;
          const sessionId = yield* startedSession;
          const taking = yield* Semaphore.make(1);
          const owedMessages: SendingState["owedMessages"] = new Map();
          const kind = handingOver({ owedMessages, taking }, owedWork);
          yield* owedWork.add(kind);
          const [first, second] = [answered(), answered()];
          const pieceOf = ({ message }: OwedMessage) => kind.owes({ message: message.id });
          const again = [owedAnew(first), owedAnew(second)] as const;

          yield* taking.withPermit(
            Effect.gen(function* () {
              owedMessages.set(second.message.id, second);
              yield* owedWork.owe(sessionId, pieceOf(second));
              yield* owedWork.wake(sessionId);
              yield* steps;
              for (const owed of again) {
                yield* owedWork.oweAnew(sessionId, pieceOf(owed));
                owedMessages.set(owed.message.id, owed);
              }
            }),
          );
          yield* steps;
          const atFirst = letGo(again);
          yield* Deferred.succeed(again[0].left, undefined);
          yield* steps;
          const afterTheFirst = letGo(again);
          yield* Deferred.succeed(again[1].left, undefined);
          yield* steps;

          assert.deepStrictEqual(atFirst, [true, false]);
          assert.deepStrictEqual(afterTheFirst, [true, true]);
          assert.deepStrictEqual(
            inDatabase(dataFolder, (db) => db.prepare("SELECT piece FROM owed_work").all()),
            [],
          );
          assert.strictEqual(owedMessages.size, 0);
        }).pipe(Effect.provideContext(services));
      }),
  );
});

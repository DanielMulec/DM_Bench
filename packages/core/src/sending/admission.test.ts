import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Option, Queue, Scope, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { BenchSettingsStore } from "../bench-settings.ts";
import { Database } from "../database/database.ts";
import { HarnessSlot } from "../harness-slot.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import { coreMigrations, databaseFileName } from "../host.ts";
import { Projects } from "../projects.ts";
import { Receipts } from "../receipts.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import type { Changes } from "../session-records/changes.ts";
import { Settings } from "../settings.ts";
import { Allow, AllowForSession, Approve, ClientRequestId, SessionItemId } from "../shapes.ts";
import type { SessionId, SessionItem, SettingsOfSession } from "../shapes.ts";
import { Snapshots } from "../snapshots.ts";
import { StoredImages } from "../stored-images.ts";
import {
  asksInItsTurn,
  hostOfItsOwn,
  planRequestId,
  presentsAPlan,
  throwawayDataFolder,
  turnRequestId,
  warmAdapterFixture,
  wholeOf,
} from "../test-support/warm-streams.ts";

/** What stands in front of a service of the Host's in one test. */
interface InFront {
  readonly records?: (real: SessionRecords["Service"]) => SessionRecords["Service"];
  readonly settings?: (real: Settings["Service"]) => Settings["Service"];
}

const same = <A>(real: A) => real;

/** Sending as the Host builds it, with no connection before it, until `stop` stops it as the Host does. */
const liveSending = Effect.fnUntraced(function* (
  adapter: HarnessAdapter,
  dataFolder: string,
  { records = same, settings = same }: InFront = {},
) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(run, Exit.void));
  const services = yield* Layer.build(
    Sending.layer.pipe(
      Layer.provideMerge(BenchSettingsStore.layer),
      Layer.provideMerge(Snapshots.layer(dataFolder)),
      Layer.provideMerge(StoredImages.layer(dataFolder)),
      Layer.provideMerge(
        Layer.effect(Settings, Effect.map(Settings, settings)).pipe(Layer.provide(Settings.layer)),
      ),
      Layer.provideMerge(
        Layer.effect(SessionRecords, Effect.map(SessionRecords, records)).pipe(
          Layer.provide(SessionRecords.layer),
        ),
      ),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(Receipts.layer),
      Layer.provide([
        Database.layer(join(dataFolder, databaseFileName), coreMigrations),
        Layer.succeed(HarnessSlot)(Option.some({ id: "warm", adapter, readyWait: () => null })),
      ]),
      Layer.provide(NodeFileSystem.layer),
    ),
  ).pipe(Scope.provide(run));
  return { services, stop: Scope.close(run, Exit.void) };
});

const newRequestId = () => ClientRequestId.make(randomUUID());
const newMessageId = () => SessionItemId.make(randomUUID());

const refusalOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const failure = Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined;
  return failure !== undefined && "reason" in failure ? failure.reason : failure?._tag;
};

const startedSession = Effect.gen(function* () {
  const projects = yield* Projects;
  const project = yield* projects.forFolder(newRequestId(), "/Users/someone/code/app");
  return (yield* projects.startSession(newRequestId(), project.id)).id;
});

const until = Effect.fnUntraced(function* (done: Effect.Effect<boolean>) {
  for (let asked = 0; asked < 10_000; asked += 1) {
    if (yield* done) {
      return;
    }
    yield* Effect.yieldNow;
  }
  return assert.fail("What was waited for did not happen.");
});

const untilItem = (
  records: SessionRecords["Service"],
  sessionId: SessionId,
  id: SessionItemId,
  is: (item: SessionItem) => boolean,
) => until(Effect.map(records.item(sessionId, id), Option.exists(is)));

const isOpen = ({ closing }: SessionItem) => closing === null;

const offersAllowForSession = ({ content }: Pick<SessionItem, "content">) =>
  content._tag === "HarnessRequest" &&
  content.request._tag === "Permission" &&
  content.request.offersAllowForSession;

const receiptsIn = (dataFolder: string) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    return db
      .prepare("SELECT request_id, outcome FROM receipts")
      .all()
      .map((row) => [row["request_id"], row["outcome"]]);
  } finally {
    db.close();
  }
};

describe("a request taken by the Host", () => {
  // The Host's stop closes its connections before this, so a Client is not told the refusal.
  it.effect("while the Host stops keeps no Receipt, and is taken at the next start", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture();
      const { services, stop } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder);
      const { records, sending, sessionId } = yield* Effect.gen(function* () {
        return {
          records: yield* SessionRecords,
          sending: yield* Sending,
          sessionId: yield* startedSession,
        };
      }).pipe(Effect.provideContext(services));
      yield* sending.send({ sessionId, itemId: newMessageId(), text: presentsAPlan });
      yield* untilItem(records, sessionId, planRequestId, isOpen);
      fixture.holdTheStop();
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };
      const approve = {
        requestId: newRequestId(),
        sessionId,
        itemId: planRequestId,
        answer: new Approve({}),
      };

      const stopping = yield* Effect.forkChild(stop);
      yield* until(Effect.sync(() => fixture.seen.inputs.includes("StopTurn")));
      const sent = yield* Effect.exit(sending.send(message));
      const answered = yield* Effect.exit(sending.answer(approve));
      const kept = receiptsIn(dataFolder).map(([requestId]) => requestId);
      const stillStopping = stopping.pollUnsafe() === undefined;
      yield* Queue.offer(fixture.control, "stopEnds");
      yield* Fiber.join(stopping);

      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const sentAgain = yield* Effect.exit(client.SendMessage(message));
      const answeredAgain = yield* Effect.exit(client.AnswerRequest(approve));
      const whole = yield* wholeOf(client, sessionId);

      assert.isTrue(stillStopping);
      assert.strictEqual(refusalOf(sent), "hostStopping");
      assert.strictEqual(refusalOf(answered), "noTurnWaiting");
      assert.notInclude(kept, message.itemId);
      assert.notInclude(kept, approve.requestId);
      assert.isTrue(Exit.isSuccess(sentAgain));
      assert.strictEqual(refusalOf(answeredAgain), "requestNotOpen");
      assert.isTrue(whole.items.some(({ id }) => id === message.itemId));
    }),
  );

  it.effect("as an answer the Harness Request offers no more as it is admitted is refused", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture();
      const [withdrawing, answerArrived] = [
        yield* Deferred.make<void>(),
        yield* Deferred.make<void>(),
      ];
      const withdraws = ({ items = [] }: Changes) =>
        items.some((item) => item.id === turnRequestId && !offersAllowForSession(item));
      const { services } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder, {
        // The save of what the Harness offers now is under way as the answer is checked, and is done
        // before the answer is admitted.
        records: (real) => ({
          ...real,
          save: (session, changes, keep) =>
            withdraws(changes)
              ? Deferred.succeed(withdrawing, undefined).pipe(
                  Effect.andThen(Deferred.await(answerArrived)),
                  Effect.andThen(real.save(session, changes, keep)),
                )
              : real.save(session, changes, keep),
          inOneStep: <A, E>(step: Effect.Effect<A, E>): Effect.Effect<A, E> =>
            Deferred.succeed(answerArrived, undefined).pipe(
              Effect.andThen(
                untilItem(real, sessionId, turnRequestId, (item) => !offersAllowForSession(item)),
              ),
              Effect.andThen(real.inOneStep(step)),
            ),
        }),
      });
      const { records, sending } = yield* Effect.gen(function* () {
        return { records: yield* SessionRecords, sending: yield* Sending };
      }).pipe(Effect.provideContext(services));
      const sessionId: SessionId = yield* startedSession.pipe(Effect.provideContext(services));
      yield* sending.send({ sessionId, itemId: newMessageId(), text: asksInItsTurn });
      yield* untilItem(records, sessionId, turnRequestId, isOpen);
      const answer = { sessionId, itemId: turnRequestId };
      const [forSession, once] = [newRequestId(), newRequestId()];
      yield* Queue.offer(fixture.control, "offersNoAllowForSession");
      yield* Deferred.await(withdrawing);
      const offeredAsItArrived = Option.exists(
        yield* records.item(sessionId, turnRequestId),
        offersAllowForSession,
      );

      const refused = yield* Effect.exit(
        sending.answer({ ...answer, requestId: forSession, answer: new AllowForSession({}) }),
      );
      yield* sending.answer({ ...answer, requestId: once, answer: new Allow({}) });
      yield* untilItem(records, sessionId, turnRequestId, ({ closing }) => closing !== null);

      assert.isTrue(offeredAsItArrived);
      assert.strictEqual(refusalOf(refused), "answerNotOffered");
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest"]);
      assert.deepStrictEqual(receiptsIn(dataFolder).slice(-2), [
        [forSession, "refused"],
        [once, "accepted"],
      ]);
    }),
  );

  it.effect("as a change of settings is checked and saved before the Harness's first answer", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture();
      const harnessAnswers = yield* Deferred.make<void>();
      const adapter = {
        ...fixture.module.harnessAdapter(),
        askDeclarations: () =>
          Effect.as(Deferred.await(harnessAnswers), {
            slashCommands: [],
            declare: () => ({ options: [], unsupportedModes: ["askForApproval" as const] }),
          }),
      };
      const { services } = yield* liveSending(adapter, dataFolder, {
        // The Harness's answer comes while the change is being checked, with time to be kept.
        settings: (real) => ({
          ...real,
          change: (sessionId, next, keep) =>
            real.change(
              sessionId,
              (current, now) =>
                Deferred.succeed(harnessAnswers, undefined).pipe(
                  Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 100 })),
                  Effect.andThen(next(current, now)),
                ),
              keep,
            ),
        }),
      });
      const told = yield* Queue.unbounded<SettingsOfSession>();
      const { sending, sessionId } = yield* Effect.gen(function* () {
        const session = yield* startedSession;
        yield* (yield* Settings).open(session).pipe(
          Stream.runForEach((settings) => Queue.offer(told, settings)),
          Effect.forkScoped,
        );
        return { sending: yield* Sending, sessionId: session };
      }).pipe(Effect.provideContext(services));
      const change = { sessionId, permissionMode: "askForApproval" } as const;
      const first = yield* Queue.take(told);

      const taken = yield* Effect.exit(
        sending.changeSettings({ ...change, requestId: newRequestId() }),
      );
      const saved = yield* Queue.take(told);
      const declared = yield* Queue.take(told);
      const later = yield* Effect.exit(
        sending.changeSettings({ ...change, requestId: newRequestId() }),
      );

      assert.isTrue(Exit.isSuccess(taken));
      assert.deepStrictEqual(
        [first, saved, declared].map((now) => [
          now.settings.permissionMode,
          now.declared.unsupportedModes,
        ]),
        [
          ["fullAccess", []],
          ["askForApproval", []],
          // Declared after the save, so the mode the Harness cannot run is shown as one it can.
          ["fullAccess", ["askForApproval"]],
        ],
      );
      assert.strictEqual(refusalOf(later), "notDeclared");
    }),
  );
});

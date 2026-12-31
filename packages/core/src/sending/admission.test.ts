import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Option, Queue, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { HostClient } from "../client/connection.ts";
import type { HarnessAdapter, HarnessAnswer } from "../harness-contract.ts";
import { Receipts } from "../receipts.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import { Allow, AllowForSession, Approve, ClientRequestId, Deny, KeepPlanning } from "../shapes.ts";
import type { SessionId, SessionItem, SessionItemId, SettingsOfSession } from "../shapes.ts";
import {
  inDatabase,
  newMessageId,
  newRequestId,
  onItsWay,
  refusalOf,
} from "../test-support/client-requests.ts";
import { hostWithItsDatabase } from "../test-support/held-database.ts";
import { servicesOn, startedSession } from "../test-support/host-services.ts";
import { settingsOf } from "../test-support/settings.ts";
import {
  asksInItsTurn,
  asksInTheBackground,
  hostOfItsOwn,
  newSession,
  planRequest,
  planRequestId,
  presentsAPlan,
  requestId as backgroundRequestId,
  send,
  throwawayDataFolder,
  turnRequestId,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "../test-support/warm-streams.ts";
import { deleteRequest, messageRequest } from "./client-requests.ts";

/** Sending as the Host builds it, with no connection before it, until `stop` stops it as the Host does. */
const liveSending = Effect.fnUntraced(function* (adapter: HarnessAdapter, dataFolder: string) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(run, Exit.void));
  const services = yield* Layer.build(servicesOn(adapter, dataFolder)).pipe(Scope.provide(run));
  return { services, stop: Scope.close(run, Exit.void) };
});

const until = Effect.fnUntraced(function* <E>(done: Effect.Effect<boolean, E>) {
  for (let asked = 0; asked < 10_000; asked += 1) {
    if (yield* done) {
      return;
    }
    yield* Effect.yieldNow;
  }
  return assert.fail("What was waited for did not happen.");
});

const unconfirmedIn = ({ items }: { readonly items: ReadonlyArray<SessionItem> }) =>
  items.filter(({ content }) => content._tag === "AnswerUnconfirmed");

const isOpen = ({ closing }: SessionItem) => closing === null;

const itemAt = (client: HostClient, sessionId: SessionId, id: SessionItemId) =>
  Effect.map(wholeOf(client, sessionId), ({ items }) => items.find((item) => item.id === id));

const untilItem = (
  client: HostClient,
  sessionId: SessionId,
  id: SessionItemId,
  is: (item: SessionItem) => boolean,
) => until(Effect.map(itemAt(client, sessionId, id), (item) => item !== undefined && is(item)));

const receiptsIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT request_id, outcome FROM receipts")
      .all()
      .map((row) => [row["request_id"], row["outcome"]]),
  );

const isClosedInTheDatabase = (dataFolder: string, id: SessionItemId) =>
  inDatabase(
    dataFolder,
    (db) => db.prepare("SELECT closing FROM session_items WHERE id = ?").get(id)?.["closing"],
  ) !== null;

const offersForSession = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare(
        "SELECT content ->> '$.request.offersAllowForSession' AS offers FROM session_items WHERE id = ?",
      )
      .get(turnRequestId),
  )?.["offers"] === 1;

/** Notes with each Receipt saved from now on what the item holds in that same transaction. */
const noteAtEachReceipt = (dataFolder: string, item: SessionItemId, itemValueSql: string) =>
  inDatabase(dataFolder, (db) =>
    db.exec(`CREATE TABLE noted (outcome TEXT, held);
             CREATE TRIGGER note_the_item AFTER INSERT ON receipts BEGIN
               INSERT INTO noted SELECT NEW.outcome, ${itemValueSql} FROM session_items
                 WHERE id = '${item}'; END`),
  );

const notedIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT outcome, held FROM noted")
      .all()
      .map((row) => [row["outcome"], row["held"]]),
  );

/**
 * A Harness's first answer, given at `answer`, which tells whether the fiber that keeps its
 * declarations had ended when a fiber it forked with the answer ran. It does not tell what a fiber
 * that had not ended waited for: the test compares one with the permit free and one with it held.
 */
const installing = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const answers = yield* Deferred.make<void>();
  const hadEnded = yield* Deferred.make<boolean>();
  return {
    askDeclarations: Effect.withFiber<HarnessAnswer>((keeping) =>
      Deferred.await(answers).pipe(
        Effect.andThen(
          Effect.forkIn(
            Effect.suspend(() => Deferred.succeed(hadEnded, keeping.pollUnsafe() !== undefined)),
            scope,
          ),
        ),
        Effect.as({
          slashCommands: [],
          declare: () => ({ options: [], unsupportedModes: ["askForApproval" as const] }),
        }),
      ),
    ),
    answer: Effect.andThen(Deferred.succeed(answers, undefined), Deferred.await(hadEnded)),
  };
});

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
      const presenting = newMessageId();
      const answered = yield* Deferred.make<void>();
      yield* Deferred.succeed(answered, undefined);
      const from = { answered, sentBy: "window", queuedAs: null };
      yield* sending.send({ sessionId, itemId: presenting, text: presentsAPlan, ...from });
      yield* until(Effect.map(records.item(sessionId, planRequestId), Option.exists(isOpen)));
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
      const sent = yield* Effect.exit(sending.send({ ...message, ...from }));
      const approved = yield* Effect.exit(sending.answer(approve));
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
      assert.strictEqual(refusalOf(approved), "noTurnWaiting");
      assert.notInclude(kept, message.itemId);
      assert.notInclude(kept, approve.requestId);
      assert.isTrue(Exit.isSuccess(sentAgain));
      assert.strictEqual(refusalOf(answeredAgain), "requestNotOpen");
      assert.isTrue(whole.items.some(({ id }) => id === message.itemId));
    }),
  );

  it.effect("as an answer is refused whose offer is withdrawn after it was looked up", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client, database, dataFolder } = yield* hostWithItsDatabase(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInItsTurn);
      yield* untilItem(client, sessionId, turnRequestId, isOpen);
      const [forSession, once] = [newRequestId(), newRequestId()];
      const answer = { sessionId, itemId: turnRequestId };
      const emittedBefore = fixture.seen.emittedReportTags.length;

      const holding = yield* database.hold;
      const refusing = yield* onItsWay(
        client,
        client.AnswerRequest({ ...answer, requestId: forSession, answer: new AllowForSession({}) }),
      );
      yield* Queue.offer(fixture.control, "offersNoAllowForSession");
      yield* until(Effect.sync(() => fixture.seen.emittedReportTags.length > emittedBefore));
      yield* onItsWay(client, Effect.void);
      // The answer's look for its Receipt goes ahead, and the read before the withdrawal's save.
      yield* holding.letOneThrough;
      const lookedUp = [offersForSession(dataFolder), refusing.pollUnsafe()];
      yield* holding.letOneThrough;
      const withdrawn = [offersForSession(dataFolder), refusing.pollUnsafe()];
      const keptByThen = receiptsIn(dataFolder).map(([requestId]) => requestId);
      yield* holding.letGo;
      const refused = yield* Fiber.join(refusing);
      yield* client.AnswerRequest({ ...answer, requestId: once, answer: new Allow({}) });
      yield* untilItem(client, sessionId, turnRequestId, ({ closing }) => closing !== null);

      assert.deepStrictEqual(lookedUp, [true, undefined]);
      assert.deepStrictEqual(withdrawn, [false, undefined]);
      assert.notInclude(keptByThen, forSession);
      assert.strictEqual(refusalOf(refused), "answerNotOffered");
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest"]);
      assert.deepStrictEqual(receiptsIn(dataFolder).slice(-2), [
        [forSession, "refused"],
        [once, "accepted"],
      ]);
    }),
  );

  // However far the answer has come as its offer is withdrawn: a check of the offer in any step
  // before the transaction that saves the Receipt would accept it at the step after.
  for (const steps of [0, 1, 2, 3, 4, 5, 6, 7]) {
    it.effect(
      `as an answer accepted only while it is offered, withdrawn at its step ${steps}`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const { client, database, dataFolder } = yield* hostWithItsDatabase(fixture);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, asksInItsTurn);
          yield* untilItem(client, sessionId, turnRequestId, isOpen);
          fixture.takeAnswersClosingNothing();
          noteAtEachReceipt(
            dataFolder,
            turnRequestId,
            "content ->> '$.request.offersAllowForSession'",
          );

          const holding = yield* database.hold;
          const answering = yield* onItsWay(
            client,
            client.AnswerRequest({
              sessionId,
              itemId: turnRequestId,
              answer: new AllowForSession({}),
            }),
          );
          yield* Effect.forEach(Array.from({ length: steps }), () => holding.letOneThrough);
          yield* holding.letGoAfter(`UPDATE session_items SET
            content = json_set(content, '$.request.offersAllowForSession', json('false'))
          WHERE id = '${turnRequestId}'`);
          const answered = yield* Fiber.join(answering);
          const kept = notedIn(dataFolder);
          yield* client.StopTurn({ sessionId });
          yield* untilEnded(client, sessionId, 1);

          assert.deepStrictEqual(
            { kept, inputs: fixture.seen.inputs },
            Exit.isSuccess(answered)
              ? { kept: [["accepted", 1]], inputs: ["AnswerRequest", "StopTurn"] }
              : { kept: [["refused", 0]], inputs: ["StopTurn"] },
          );
          // Its first step looks for its Receipt, and by the last it is through.
          if (steps === 0 || steps === 7) {
            assert.strictEqual(refusalOf(answered), steps === 0 ? "answerNotOffered" : undefined);
          }
        }),
    );
  }

  it.effect(
    "as an answer is compared with the one saved, which no later word of the Harness's changes",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, database, dataFolder } = yield* hostWithItsDatabase(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInTheBackground);
        yield* untilItem(client, sessionId, backgroundRequestId, isOpen);
        fixture.takeAnswersClosingNothing();
        const answer = { sessionId, itemId: backgroundRequestId };
        yield* client.AnswerRequest({ ...answer, answer: new Allow({}) });
        const emittedBefore = fixture.seen.emittedReportTags.length;

        const holding = yield* database.hold;
        yield* Queue.offer(fixture.control, "recordsADenial");
        yield* until(Effect.sync(() => fixture.seen.emittedReportTags.length > emittedBefore));
        const comparing = yield* onItsWay(
          client,
          client.AnswerRequest({ ...answer, answer: new Allow({}) }),
        );
        const closedAsItArrived = isClosedInTheDatabase(dataFolder, backgroundRequestId);
        yield* holding.letGo;
        const asSaved = yield* Fiber.join(comparing);
        const asTheHarnessSaid = yield* Effect.exit(
          client.AnswerRequest({ ...answer, answer: new Deny({ words: null }) }),
        );

        assert.isTrue(closedAsItArrived);
        assert.isTrue(Exit.isSuccess(asSaved));
        assert.strictEqual(refusalOf(asTheHarnessSaid), "requestNotOpen");
        assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest"]);
      }),
  );

  // However far the answer has come as the Harness closes its request with none.
  for (const steps of [1, 2, 3, 4, 5, 6, 7]) {
    it.effect(
      `as an answer the Harness gives the request up at its step ${steps} is saved and at once said not to be confirmed`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const { client, database } = yield* hostWithItsDatabase(fixture);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, asksInItsTurn);
          yield* untilItem(client, sessionId, turnRequestId, isOpen);
          fixture.takeAnswersClosingNothing();
          const emittedBefore = fixture.seen.emittedReportTags.length;

          const holding = yield* database.hold;
          const answering = yield* onItsWay(
            client,
            client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) }),
          );
          yield* Effect.forEach(Array.from({ length: steps }), () => holding.letOneThrough);
          yield* Queue.offer(fixture.control, "givesTheRequestUp");
          yield* until(Effect.sync(() => fixture.seen.emittedReportTags.length > emittedBefore));
          yield* onItsWay(client, Effect.void);
          yield* holding.letGo;
          const answered = yield* Fiber.join(answering);
          yield* untilItem(client, sessionId, turnRequestId, ({ closing }) => closing !== null);
          const unconfirmed = Effect.map(wholeOf(client, sessionId), ({ items }) =>
            items.filter(({ content }) => content._tag === "AnswerUnconfirmed"),
          );
          yield* until(Effect.map(unconfirmed, (lines) => lines.length > 0));
          const request = yield* itemAt(client, sessionId, turnRequestId);

          assert.isTrue(Exit.isSuccess(answered));
          assert.strictEqual(request?.closing, "completed");
          assert.lengthOf(yield* unconfirmed, 1);
          assert.strictEqual(fixture.seen.open, 1);
        }),
    );
  }

  it.effect(
    "as an answer a report of the Harness's waits with never replaces it once accepted",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, database } = yield* hostWithItsDatabase(fixture);
        const other = yield* newSession(client);
        yield* send(client, other, worksOn);
        yield* untilSeen(client, () => fixture.starts.length === 1);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlan);
        yield* untilItem(client, sessionId, planRequestId, isOpen);
        fixture.takeAnswersClosingNothing();
        const emittedBefore = fixture.seen.emittedReportTags.length;
        const emitted = (reports: number) =>
          until(
            Effect.sync(() => fixture.seen.emittedReportTags.length === emittedBefore + reports),
          );

        const holding = yield* database.hold;
        const answering = yield* onItsWay(
          client,
          client.AnswerRequest({
            sessionId,
            itemId: planRequestId,
            answer: new KeepPlanning({ words: null }),
          }),
        );
        // The other Session's Turn ends, whose save has the permit that the report and then the answer
        // wait for once the answer's look for its Receipt went ahead.
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* emitted(1);
        yield* onItsWay(client, Effect.void);
        yield* Queue.offer(fixture.control, planRequest(new Approve({})));
        yield* emitted(2);
        yield* onItsWay(client, Effect.void);
        yield* holding.letOneThrough;
        yield* onItsWay(client, Effect.void);
        yield* holding.letGo;
        const answered = yield* Fiber.join(answering);
        yield* untilItem(client, sessionId, planRequestId, ({ closing }) => closing !== null);
        const whole = yield* wholeOf(client, sessionId);
        const request = whole.items.find(({ id }) => id === planRequestId)?.content;

        assert.strictEqual(refusalOf(answered), "requestNotOpen");
        assert.deepStrictEqual(
          request?._tag === "HarnessRequest" ? request.request.answer : null,
          new Approve({}),
        );
        assert.isFalse(whole.items.some(({ content }) => content._tag === "AnswerUnconfirmed"));
      }),
  );

  it.effect(
    "as an answer accepted before a report of the Harness's stays, with the Session's Plan, when that says otherwise",
    () =>
      Effect.gen(function* () {
        const { module, ...fixture } = warmAdapterFixture();
        const withPlan = {
          ...module,
          harnessAdapter: () => ({ ...module.harnessAdapter(), plan: true }),
        };
        const { client, database } = yield* hostWithItsDatabase({ module: withPlan });
        const sessionId = yield* newSession(client);
        yield* client.ChangeSessionSettings({ sessionId, plan: true });
        yield* send(client, sessionId, presentsAPlan);
        yield* untilItem(client, sessionId, planRequestId, isOpen);
        fixture.takeAnswersClosingNothing();
        const emittedBefore = fixture.seen.emittedReportTags.length;

        const holding = yield* database.hold;
        const answering = yield* onItsWay(
          client,
          client.AnswerRequest({
            sessionId,
            itemId: planRequestId,
            answer: new KeepPlanning({ words: null }),
          }),
        );
        // Once its look for its Receipt went ahead, the answer has the permit that the report waits for.
        yield* holding.letOneThrough;
        yield* Queue.offer(fixture.control, planRequest(new Approve({})));
        yield* until(Effect.sync(() => fixture.seen.emittedReportTags.length > emittedBefore));
        yield* onItsWay(client, Effect.void);
        const answeredMeanwhile = answering.pollUnsafe() !== undefined;
        yield* holding.letGo;
        const answered = yield* Fiber.join(answering);
        yield* until(
          Effect.map(wholeOf(client, sessionId), (whole) => unconfirmedIn(whole).length > 0),
        );
        const whole = yield* wholeOf(client, sessionId);
        const request = whole.items.find(({ id }) => id === planRequestId);
        const content = request?.content;

        assert.isFalse(answeredMeanwhile);
        assert.isTrue(Exit.isSuccess(answered));
        assert.strictEqual(request?.closing, "completed");
        assert.deepStrictEqual(
          content?._tag === "HarnessRequest" ? content.request.answer : null,
          new KeepPlanning({ words: null }),
        );
        assert.lengthOf(unconfirmedIn(whole), 1);
        assert.isTrue((yield* settingsOf(client, sessionId)).settings.plan);
      }),
  );

  // However far the answer has come as the record of its Harness Request gets another.
  for (const steps of [0, 1, 2, 3, 4, 5, 6, 7]) {
    it.effect(
      `as an answer accepted a second time only while the record holds it, changed at its step ${steps}`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const { client, database, dataFolder } = yield* hostWithItsDatabase(fixture);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, asksInTheBackground);
          yield* untilItem(client, sessionId, backgroundRequestId, isOpen);
          fixture.takeAnswersClosingNothing();
          const answer = { sessionId, itemId: backgroundRequestId, answer: new Allow({}) };
          yield* client.AnswerRequest(answer);
          noteAtEachReceipt(dataFolder, backgroundRequestId, "content ->> '$.request.answer._tag'");

          const holding = yield* database.hold;
          const answering = yield* onItsWay(client, client.AnswerRequest(answer));
          yield* Effect.forEach(Array.from({ length: steps }), () => holding.letOneThrough);
          yield* holding.letGoAfter(`UPDATE session_items SET closing = 'completed',
            content = json_set(content, '$.request.answer', json('{"_tag":"Deny","words":null}'))
          WHERE id = '${backgroundRequestId}'`);
          const answered = yield* Fiber.join(answering);
          const kept = notedIn(dataFolder);

          assert.deepStrictEqual(kept, [
            Exit.isSuccess(answered) ? ["accepted", "Allow"] : ["refused", "Deny"],
          ]);
          // Its first step looks for its Receipt, and by the last it is through.
          if (steps === 0 || steps === 7) {
            assert.strictEqual(refusalOf(answered), steps === 0 ? "requestNotOpen" : undefined);
          }
        }),
    );
  }

  it.effect("as a change of settings is checked and saved before the Harness's first answer", () =>
    Effect.gen(function* () {
      const [atThePermit, withThePermitFree] = [yield* installing, yield* installing];
      const free = "/Users/someone/code/free";
      const fixture = warmAdapterFixture();
      const adapter: HarnessAdapter = {
        ...fixture.module.harnessAdapter(),
        askDeclarations: (folder) =>
          (folder === free ? withThePermitFree : atThePermit).askDeclarations,
      };
      const { client, database } = yield* hostWithItsDatabase({
        module: { id: "warm", harnessAdapter: () => adapter },
      });
      const sessionId = yield* newSession(client);
      const elsewhere = yield* client.ProjectForFolder({ folder: free });
      const { id: other } = yield* client.StartSession({ projectId: elsewhere.id });
      const told = yield* Queue.unbounded<SettingsOfSession>();
      yield* client.OpenSessionSettings({ sessionId }).pipe(
        Stream.runForEach((settings) => Queue.offer(told, settings)),
        Effect.forkScoped,
      );
      const change = { sessionId, permissionMode: "askForApproval" } as const;
      const first = yield* Queue.take(told);
      yield* settingsOf(client, other);

      const endedThere = yield* withThePermitFree.answer;
      const declaredThere = (yield* settingsOf(client, other)).declared.unsupportedModes;
      const holding = yield* database.hold;
      const changing = yield* onItsWay(client, client.ChangeSessionSettings(change));
      // Past the look for its Receipt, the change waits to read the settings, under their permit.
      yield* holding.letOneThrough;
      const endedHere = yield* atThePermit.answer;
      const changed = changing.pollUnsafe();
      yield* holding.letGo;
      const taken = yield* Fiber.join(changing);
      const saved = yield* Queue.take(told);
      const declared = yield* Queue.take(told);
      const later = yield* Effect.exit(client.ChangeSessionSettings(change));

      assert.isTrue(endedThere);
      assert.deepStrictEqual(declaredThere, ["askForApproval"]);
      assert.isFalse(endedHere);
      assert.isUndefined(changed);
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

describe("one id asked for by two requests", () => {
  it.effect("is looked up and held in one turn, which another request under it waits for", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { services } = yield* liveSending(
        warmAdapterFixture().module.harnessAdapter(),
        dataFolder,
      );
      const { receipts, sessionId } = yield* Effect.gen(function* () {
        return { receipts: yield* Receipts, sessionId: yield* startedSession };
      }).pipe(Effect.provideContext(services));
      const requestId = newRequestId();
      const message = {
        sessionId,
        itemId: newMessageId(),
        text: "Hello.",
        sentBy: "window",
        queuedAs: null,
        answered: Deferred.makeUnsafe<void>(),
      };
      const [begun, holds] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];

      const deleting = yield* Effect.forkChild(
        receipts.once(deleteRequest({ requestId, sessionId }), (_keep, holdId) =>
          Deferred.succeed(begun, undefined).pipe(
            Effect.andThen(Deferred.await(holds)),
            Effect.andThen(Effect.sync(holdId)),
          ),
        ),
      );
      yield* Deferred.await(begun);
      const sending = yield* Effect.forkChild(
        Effect.exit(
          receipts.once(messageRequest(requestId, message), (_keep, holdId) => Effect.sync(holdId)),
        ),
        { startImmediately: true },
      );
      const sentMeanwhile = sending.pollUnsafe();
      yield* Deferred.succeed(holds, undefined);
      const release = yield* Fiber.join(deleting);
      const sent = yield* Fiber.join(sending);
      release();
      const sentAfter = yield* Effect.exit(
        receipts.once(messageRequest(requestId, message), () => Effect.void),
      );

      assert.isUndefined(sentMeanwhile);
      assert.strictEqual(refusalOf(sent), "RequestIdUsed");
      assert.isTrue(Exit.isSuccess(sentAfter));
    }),
  );

  for (const first of ["message", "delete"] as const) {
    it.effect(`goes to one of them where they arrive together, the ${first} first`, () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture("1 second", () => Queue.take(answers));
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        const deleted = yield* newSession(client);
        for (const each of [sessionId, deleted]) {
          yield* send(client, each, "Hello.");
          yield* untilEnded(client, each, 1);
        }
        const itemId = newMessageId();
        const message = client.SendMessage({ sessionId, itemId, text: "Hello again." });
        const deletion = client.DeleteSession({
          requestId: ClientRequestId.make(itemId),
          sessionId: deleted,
        });
        const refusals = yield* Queue.unbounded<unknown>();
        const asks = [message, deletion].map((ask) =>
          Effect.flatMap(Effect.exit<void, { readonly _tag: string }, never>(ask), (exit) =>
            Queue.offer(refusals, refusalOf(exit)),
          ),
        );

        const both = yield* Effect.forkChild(
          Effect.all(first === "message" ? asks : asks.toReversed(), { concurrency: "unbounded" }),
        );
        const refused = yield* Queue.take(refusals);
        yield* untilSeen(client, () => fixture.seen.asked.length + fixture.seen.ending === 1);
        const taken = [fixture.seen.asked.length, fixture.seen.ending];
        yield* Queue.offer(answers, true);
        yield* TestClock.adjust("2 seconds");
        const carriedOut = yield* Queue.take(refusals);
        yield* Fiber.join(both);

        assert.strictEqual(refused, taken[0] === 1 ? "RequestIdUsed" : "itemIdTaken");
        assert.isUndefined(carriedOut);
        assert.deepStrictEqual(
          taken.toSorted((a, b) => a - b),
          [0, 1],
        );
      }),
    );
  }

  it.effect("answers a saved message as saved, also while a delete asks under its id", () =>
    Effect.gen(function* () {
      const { client, database } = yield* hostWithItsDatabase(warmAdapterFixture());
      const sessionId = yield* newSession(client);
      const other = yield* newSession(client);
      const itemId = yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);

      const holding = yield* database.hold;
      const deleting = yield* onItsWay(
        client,
        client.DeleteSession({ requestId: ClientRequestId.make(itemId), sessionId: other }),
      );
      const sending = yield* onItsWay(
        client,
        client.SendMessage({ sessionId, itemId, text: "Hello." }),
      );
      const waiting = [deleting, sending].every((asked) => asked.pollUnsafe() === undefined);
      yield* holding.letGo;
      const [deleted, sent] = [yield* Fiber.join(deleting), yield* Fiber.join(sending)];

      assert.isTrue(waiting);
      assert.strictEqual(refusalOf(deleted), "RequestIdUsed");
      assert.isTrue(Exit.isSuccess(sent));
      assert.strictEqual((yield* wholeOf(client, other)).items.length, 0);
    }),
  );
});

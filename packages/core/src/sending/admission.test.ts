import { assert, describe, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { join } from "node:path";

import type { HostClient } from "../client/connection.ts";
import type { HarnessAdapter, HarnessAnswer } from "../harness-contract.ts";
import { databaseFileName } from "../host.ts";
import { Receipts } from "../receipts.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import {
  Allow,
  AllowForSession,
  Approve,
  ClientRequestId,
  Deny,
  KeepPlanning,
  PickedOptions,
  QuestionAnswers,
  SessionId,
} from "../shapes.ts";
import type { SessionItem, SessionItemId, SettingsOfSession } from "../shapes.ts";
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
  asksAQuestion,
  asksAQuestionInATask,
  asksInItsTurn,
  asksInTheBackground,
  asksTwoQuestions,
  ended,
  endsOf,
  givenUpAtAStop,
  hostOfItsOwn,
  joinMovingClock,
  newSession,
  otherQuestionId,
  planRequest,
  planRequestId,
  presentsAPlan,
  questionId,
  questionRequest,
  requestId as backgroundRequestId,
  send,
  startsATask,
  subagentsQuestionId,
  takenAtTheGate,
  taskId,
  throwawayDataFolder,
  turnRequestId,
  untilEnded,
  untilSeen,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "../test-support/warm-streams.ts";
import { until, untilHolds, untilWhole } from "../test-support/waits.ts";
import { deleteRequest, messageRequest } from "./client-requests.ts";

/** Sending as the Host builds it, with no connection before it, until `stop` stops it as the Host does. */
const liveSending = Effect.fnUntraced(function* (...on: Parameters<typeof servicesOn>) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(run, Exit.void));
  const services = yield* Layer.build(servicesOn(...on)).pipe(Scope.provide(run));
  return { services, stop: Scope.close(run, Exit.void) };
});

const lettingOthersRun = { between: Effect.yieldNow, looks: 10_000 };

const untilSaved = <Seen, E, R>(
  look: Effect.Effect<Seen, E, R>,
  holds: (seen: Seen) => boolean,
  awaited: string,
) =>
  Effect.asVoid(
    untilHolds({
      ...lettingOthersRun,
      awaited,
      look,
      holds,
      told: (last) => JSON.stringify(last, null, 2) ?? "nothing",
    }),
  );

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
) =>
  Effect.asVoid(
    untilWhole(
      client,
      sessionId,
      ({ items }) => items.some((item) => item.id === id && is(item)),
      `the Session Item ${id} as ${String(is)}`,
      lettingOthersRun,
    ),
  );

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

const sendingWithTwoSessions = Effect.gen(function* () {
  const sending = yield* Sending;
  const answered = yield* Deferred.make<void>();
  yield* Deferred.succeed(answered, undefined);
  return {
    records: yield* SessionRecords,
    sending,
    sessionId: yield* startedSession,
    other: yield* startedSession,
    say: (sessionId: SessionId, text: string) =>
      sending.send({
        sessionId,
        itemId: newMessageId(),
        text,
        answered,
        sentBy: "window",
        queuedAs: null,
      }),
  };
});

/** Runs `run` and tells at which permits it, and the fibers it started, wait. */
const notingItsPermits = <A, E>(run: Effect.Effect<A, E>) => {
  const waiting = new Map<object, object>();
  return {
    permits: () => [...waiting.values()],
    // oxlint-disable-next-line effecttsgo/experimental-api-usage -- tells that a fiber waits at a permit
    run: Effect.withSupervisor(run, {
      onStart: () => {},
      onEnd: () => {},
      onBlock: (fiber, blockedOn) => {
        if (Semaphore.isSemaphore(blockedOn)) {
          waiting.set(fiber, blockedOn);
        }
      },
      onUnblock: (fiber) => {
        waiting.delete(fiber);
      },
    }),
  };
};

/** An answer to `subagentsQuestionId`. */
const colour = (label: string) =>
  new QuestionAnswers({ answers: [new PickedOptions({ labels: [label] })] });

/** An answer to `questionId`. */
const blueAnd = (file: string) =>
  new QuestionAnswers({
    answers: [new PickedOptions({ labels: ["Blue"] }), new PickedOptions({ labels: [file] })],
  });

/**
 * A Session whose Turn asks `asks` and is stopped by the user, which its Harness tells nothing of, on a
 * Host that then stops, and waits for another Session's Turn until `letTheHostStop` moves the clock.
 */
const stoppedByTheUserThenTheHost = Effect.fnUntraced(function* (
  asks: string,
  request: SessionItemId,
) {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  const { services, stop } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder);
  const { other, records, say, sending, sessionId } = yield* sendingWithTwoSessions.pipe(
    Effect.provideContext(services),
  );
  const itemIs = (id: SessionItemId, is: (item: SessionItem) => boolean) =>
    untilSaved(records.item(sessionId, id), Option.exists(is), `the item ${id} as ${String(is)}`);
  yield* say(sessionId, asks);
  yield* itemIs(request, isOpen);
  yield* say(other, takenAtTheGate);
  yield* until(() => fixture.starts.length === 2);
  fixture.holdTheStop();
  yield* sending.stop({ requestId: newRequestId(), sessionId });

  const noSession = SessionId.make("none");
  const stopping = yield* Effect.forkChild(stop);
  // A Host that does not stop refuses it as sent to no Session of its own.
  yield* untilSaved(
    Effect.map(Effect.exit(say(noSession, "Hello.")), refusalOf),
    (refusal) => refusal === "hostStopping",
    "the refusal of a message because the Host stops",
  );
  const letTheHostStop = joinMovingClock(stopping, "1 second");
  return { dataFolder, fixture, itemIs, letTheHostStop, records, sending, sessionId, stopping };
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
      yield* untilSaved(
        records.item(sessionId, planRequestId),
        Option.exists(isOpen),
        "the open plan",
      );
      fixture.holdTheStop();
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };
      const approve = {
        requestId: newRequestId(),
        sessionId,
        itemId: planRequestId,
        answer: new Approve({}),
      };

      const stopping = yield* Effect.forkChild(stop);
      yield* until(() => fixture.seen.inputs.includes("StopTurn"));
      const sent = yield* Effect.exit(sending.send({ ...message, ...from }));
      const approved = yield* Effect.exit(
        sending.answer({ ...approve, hostAnswered: from.answered }),
      );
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

  it.effect(
    "as an answer to a question a restart left open is not saved where the Host begins to stop while the open stream is asked",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksTwoQuestions);
        yield* untilItem(client, sessionId, otherQuestionId, isOpen);
        yield* stopHost;
        const fixture = warmAdapterFixture(undefined, () => Effect.never);
        const { services, stop } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder);
        const { records, sending } = yield* Effect.gen(function* () {
          return { records: yield* SessionRecords, sending: yield* Sending };
        }).pipe(Effect.provideContext(services));
        yield* records.closeLeftOpen({
          secondSnapshots: () => Effect.void,
          sessionsToGoOn: Effect.succeed([]),
          continuation: () => Effect.void,
        });
        const hostAnswered = yield* Deferred.make<void>();
        yield* Deferred.succeed(hostAnswered, undefined);
        const blue = new PickedOptions({ labels: ["Blue"] });
        const answer = (itemId: SessionItemId, answers: ReadonlyArray<PickedOptions>) => ({
          requestId: newRequestId(),
          sessionId,
          itemId,
          answer: new QuestionAnswers({ answers }),
          hostAnswered,
        });
        yield* sending.answer(answer(questionId, [blue, new PickedOptions({ labels: ["a.txt"] })]));
        yield* untilSaved(records.openTurnOf(sessionId), Option.isNone, "the end of the Turn");
        const second = answer(otherQuestionId, [blue]);

        const answering = yield* Effect.forkChild(Effect.exit(sending.answer(second)));
        yield* until(() => fixture.seen.asked.length === 1);
        yield* stop;
        const refused = yield* Fiber.join(answering);
        const saved = inDatabase(dataFolder, (db) => ({
          open: db.prepare("SELECT id FROM session_items WHERE closing IS NULL").all(),
          turns: db.prepare("SELECT id FROM turns").all().length,
          queued: db.prepare("SELECT id FROM queued_messages").all().length,
        }));

        assert.strictEqual(refusalOf(refused), "noTurnWaiting");
        assert.deepStrictEqual(
          saved.open.map((row) => row["id"]),
          [otherQuestionId],
        );
        assert.deepStrictEqual([saved.turns, saved.queued], [2, 0]);
        assert.notInclude(
          receiptsIn(dataFolder).map(([requestId]) => requestId),
          second.requestId,
        );
      }),
  );

  it.effect(
    "as a stop of the user's closes the question of a Background Task's subagent, also where the Harness tells it only once the Host stops, which waits for another Session's Turn",
    () =>
      Effect.gen(function* () {
        const { fixture, itemIs, letTheHostStop, records, sessionId, stopping } =
          yield* stoppedByTheUserThenTheHost(asksAQuestionInATask, subagentsQuestionId);
        yield* Queue.offerAll(fixture.control, givenUpAtAStop(asksAQuestionInATask));
        yield* itemIs(taskId, ({ closing }) => closing === "interrupted");
        const question = yield* records.item(sessionId, subagentsQuestionId);
        const stillStopping = stopping.pollUnsafe() === undefined;
        yield* letTheHostStop;

        assert.isTrue(stillStopping);
        assert.strictEqual(Option.getOrUndefined(question)?.closing, "interrupted");
      }),
  );

  it.effect(
    "as an answer to a subagent's question is refused at the next start where the user had stopped the Turn and only its end is told once the Host stops",
    () =>
      Effect.gen(function* () {
        const { dataFolder, fixture, letTheHostStop, records, sessionId, stopping } =
          yield* stoppedByTheUserThenTheHost(asksAQuestionInATask, subagentsQuestionId);
        yield* Queue.offer(fixture.control, "stopEnds");
        yield* untilSaved(records.openTurnOf(sessionId), Option.isNone, "the end of the Turn");
        const stillStopping = stopping.pollUnsafe() === undefined;
        yield* letTheHostStop;

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const question = yield* itemAt(client, sessionId, subagentsQuestionId);
        const task = yield* itemAt(client, sessionId, taskId);
        const answer = new QuestionAnswers({
          answers: [new PickedOptions({ labels: ["Blue"] })],
        });
        const late = yield* Effect.exit(
          client.AnswerRequest({ sessionId, itemId: subagentsQuestionId, answer }),
        );

        assert.isTrue(stillStopping);
        assert.strictEqual(question?.closing, "interrupted");
        assert.strictEqual(task?.closing, "interrupted");
        assert.strictEqual(refusalOf(late), "requestNotOpen");
      }),
  );

  it.effect.each([
    ["the stopped Turn", [asksAQuestionInATask], []],
    [
      "the Turn before the stopped one",
      [startsATask, worksOn],
      [questionRequest(subagentsQuestionId)],
    ],
  ] as const)(
    "as an answer to a subagent's question is refused at the next start where a kill came between the save of a stopped Turn's end and the one that closes the question, its task begun in %s",
    ([, says, asked]) =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const asKilled = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        fixture.tellAtTheStopOnly([ended("interrupted")]);
        const [closing, goesOn] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
        const { services } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder, {
          records: (records) => ({
            ...records,
            save: (of, changes, beside) =>
              (changes.items ?? []).some(
                ({ closing: closes, id }) => id === subagentsQuestionId && closes !== null,
              )
                ? Deferred.succeed(closing, undefined).pipe(
                    Effect.andThen(Deferred.await(goesOn)),
                    Effect.andThen(records.save(of, changes, beside)),
                  )
                : records.save(of, changes, beside),
          }),
        });
        const { records, say, sending, sessionId } = yield* sendingWithTwoSessions.pipe(
          Effect.provideContext(services),
        );
        const openTurn = records.openTurnOf(sessionId);
        for (const [index, text] of says.entries()) {
          yield* untilSaved(openTurn, Option.isNone, "the end of the Turn");
          yield* say(sessionId, text);
          yield* until(() => fixture.seen.opened + fixture.seen.startTurns.length > index);
        }
        yield* Queue.offerAll(fixture.control, asked);
        yield* untilSaved(
          records.item(sessionId, subagentsQuestionId),
          Option.exists(isOpen),
          "the open question",
        );
        yield* sending.stop({ requestId: newRequestId(), sessionId });
        yield* Deferred.await(closing);
        inDatabase(dataFolder, (db) =>
          db.prepare("VACUUM INTO ?").run(join(asKilled, databaseFileName)),
        );
        yield* Deferred.succeed(goesOn, undefined);
        const left = inDatabase(asKilled, (db) => ({
          ends: db.prepare("SELECT end_reason FROM turns ORDER BY rowid").all(),
          question: db
            .prepare("SELECT closing FROM session_items WHERE id = ?")
            .get(subagentsQuestionId),
        }));

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), asKilled);
        const whole = yield* wholeOf(client, sessionId);
        const question = yield* itemAt(client, sessionId, subagentsQuestionId);
        const late = yield* Effect.exit(
          client.AnswerRequest({ sessionId, itemId: subagentsQuestionId, answer: colour("Blue") }),
        );

        assert.strictEqual(left.ends.at(-1)?.["end_reason"], "interrupted");
        assert.isNull(left.question?.["closing"]);
        assert.strictEqual(endsOf(whole).at(-1), "interrupted");
        assert.strictEqual(question?.closing, "cancelled");
        assert.strictEqual(refusalOf(late), "requestNotOpen");
      }),
  );

  it.effect.each([
    ["the Turn's", asksAQuestion, questionId, blueAnd("a.txt"), blueAnd("b.txt")],
    ["a subagent's", asksAQuestionInATask, subagentsQuestionId, colour("Blue"), colour("Green")],
  ] as const)(
    "as an answer to %s question is refused for good where the Harness had ended by itself before the Host began to stop",
    ([, asks, itemId, answer, otherAnswer]) =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const [handing, goesOn] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
        const held = new Set<SessionId>();
        const happened = new Array<string>();
        const { services, stop } = yield* liveSending(fixture.module.harnessAdapter(), dataFolder, {
          records: (records) => ({
            ...records,
            markHanding: (of, message) =>
              Effect.suspend(() =>
                held.has(of)
                  ? Effect.andThen(Deferred.succeed(handing, undefined), Deferred.await(goesOn))
                  : Effect.void,
              ).pipe(Effect.andThen(records.markHanding(of, message))),
            markNeverRead: (of, message) =>
              Effect.andThen(
                Effect.sync(() => held.has(of) && happened.push("the Host stops")),
                records.markNeverRead(of, message),
              ),
            item: (of, id) =>
              Effect.tap(records.item(of, id), (found) =>
                Effect.sync(
                  () =>
                    held.size > 0 &&
                    happened.push(
                      `the answer finds it ${Option.exists(found, isOpen) ? "open" : "closed"}`,
                    ),
                ),
              ),
          }),
        });
        const { other, records, say, sending, sessionId } = yield* sendingWithTwoSessions.pipe(
          Effect.provideContext(services),
        );
        const hostAnswered = yield* Deferred.make<void>();
        yield* Deferred.succeed(hostAnswered, undefined);
        const stream = notingItsPermits(say(sessionId, asks));
        yield* stream.run;
        yield* untilSaved(
          records.item(sessionId, itemId),
          Option.exists(isOpen),
          "the open question",
        );
        yield* say(other, worksOnThenReads);
        yield* until(() => fixture.starts.length === 2);
        const requestId = newRequestId();
        const request = { requestId, sessionId, itemId };

        // The hand-over keeps the permit of `taking`, for which the stream's end, the Host's stop and the
        // answer then wait in this order. The stop takes the message back, which the Harness never reads.
        held.add(other);
        yield* say(other, "Read this later.");
        yield* Deferred.await(handing);
        yield* Queue.offer(fixture.control, "ends");
        yield* until(() => fixture.seen.open === 1 && stream.permits().length > 0);
        const theStop = notingItsPermits(stop);
        const stopping = yield* Effect.forkChild(theStop.run);
        yield* until(() => theStop.permits().length > 0);
        const theAnswer = notingItsPermits(
          Effect.exit(sending.answer({ ...request, answer, hostAnswered })),
        );
        const answering = yield* Effect.forkChild(theAnswer.run);
        const [taking] = theStop.permits();
        yield* until(() => theAnswer.permits().some((permit) => permit === taking));
        const waitedFor = [stream, theStop, theAnswer].map(({ permits }) => permits());
        yield* Deferred.succeed(goesOn, undefined);
        const refused = yield* Fiber.join(answering);
        const inOrder = [...happened];
        const kept = receiptsIn(dataFolder).filter(([id]) => id === requestId);
        yield* joinMovingClock(stopping, "1 second");

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(client, sessionId);
        const changed = yield* Effect.exit(
          client.AnswerRequest({ ...request, answer: otherAnswer }),
        );
        const underANewId = yield* Effect.exit(
          client.AnswerRequest({ sessionId, itemId, answer: otherAnswer }),
        );

        assert.isDefined(taking);
        assert.deepStrictEqual(waitedFor, [[taking], [taking], [taking]]);
        assert.deepStrictEqual(inOrder, ["the Host stops", "the answer finds it open"]);
        assert.strictEqual(refusalOf(refused), "noTurnWaiting");
        assert.deepStrictEqual(kept, [[requestId, "refused"]]);
        assert.strictEqual(refusalOf(changed), "RequestIdUsed");
        assert.strictEqual(refusalOf(underANewId), "requestNotOpen");
        assert.deepStrictEqual(endsOf(whole), ["failed"]);
      }),
  );

  it.effect(
    "as an answer to a question whose Turn the user had stopped is refused for good, also where the Host stops by then",
    () =>
      Effect.gen(function* () {
        const { dataFolder, letTheHostStop, sending, sessionId, stopping } =
          yield* stoppedByTheUserThenTheHost(asksAQuestion, questionId);
        const requestId = newRequestId();
        const answered = (file: string) => ({
          requestId,
          sessionId,
          itemId: questionId,
          answer: blueAnd(file),
        });
        const hostAnswered = yield* Deferred.make<void>();
        const refused = yield* Effect.exit(sending.answer({ ...answered("a.txt"), hostAnswered }));
        const kept = receiptsIn(dataFolder).filter(([id]) => id === requestId);
        const stillStopping = stopping.pollUnsafe() === undefined;
        yield* letTheHostStop;

        const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const same = yield* Effect.exit(client.AnswerRequest(answered("a.txt")));
        const other = yield* Effect.exit(client.AnswerRequest(answered("b.txt")));
        const question = yield* itemAt(client, sessionId, questionId);

        assert.isTrue(stillStopping);
        assert.strictEqual(refusalOf(refused), "noTurnWaiting");
        assert.deepStrictEqual(kept, [[requestId, "refused"]]);
        assert.strictEqual(refusalOf(same), "noTurnWaiting");
        assert.strictEqual(refusalOf(other), "RequestIdUsed");
        assert.strictEqual(question?.closing, "cancelled");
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
      yield* until(() => fixture.seen.emittedReportTags.length > emittedBefore);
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
  for (const steps of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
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
          // Its first steps look for its Receipt, and by the last it is through.
          if (steps === 0 || steps === 8) {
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
        yield* until(() => fixture.seen.emittedReportTags.length > emittedBefore);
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

  /** The answer to a permission, `steps` of it done as the Harness gives the request up. */
  const answeredAsItIsGivenUp = Effect.fnUntraced(function* (steps: number) {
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
    yield* until(() => fixture.seen.emittedReportTags.length > emittedBefore);
    yield* onItsWay(client, Effect.void);
    yield* holding.letGo;
    const answered = yield* Fiber.join(answering);
    yield* untilItem(client, sessionId, turnRequestId, ({ closing }) => closing !== null);
    return { answered, client, fixture, sessionId };
  });

  it.effect(
    "as an answer is refused where the Harness gives the request up before the check, and nothing more is said",
    () =>
      Effect.gen(function* () {
        const { answered, client, fixture, sessionId } = yield* answeredAsItIsGivenUp(1);
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(refusalOf(answered), "requestNotOpen");
        assert.strictEqual(
          whole.items.find(({ id }) => id === turnRequestId)?.closing,
          "interrupted",
        );
        assert.lengthOf(unconfirmedIn(whole), 0);
        assert.deepStrictEqual(fixture.seen.inputs, []);
      }),
  );

  // However far the answer has come, its look for its Receipt done, as the Harness closes its request
  // with none.
  for (const steps of [2, 3, 4, 5, 6, 7, 8]) {
    it.effect(
      `as an answer the Harness gives the request up at its step ${steps} is saved and at once said not to be confirmed`,
      () =>
        Effect.gen(function* () {
          const { answered, client, fixture, sessionId } = yield* answeredAsItIsGivenUp(steps);
          const unconfirmed = Effect.map(wholeOf(client, sessionId), unconfirmedIn);
          yield* untilSaved(
            unconfirmed,
            (lines) => lines.length > 0,
            "the answer left unconfirmed",
          );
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
          until(() => fixture.seen.emittedReportTags.length === emittedBefore + reports);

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
        // Once its two looks for its Receipt went ahead, the answer has the permit the report waits for.
        yield* holding.letOneThrough;
        yield* holding.letOneThrough;
        yield* Queue.offer(fixture.control, planRequest(new Approve({})));
        yield* until(() => fixture.seen.emittedReportTags.length > emittedBefore);
        yield* onItsWay(client, Effect.void);
        const answeredMeanwhile = answering.pollUnsafe() !== undefined;
        yield* holding.letGo;
        const answered = yield* Fiber.join(answering);
        yield* untilWhole(
          client,
          sessionId,
          (whole) => unconfirmedIn(whole).length > 0,
          "the answer left unconfirmed",
          lettingOthersRun,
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
  for (const steps of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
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
          // Its first steps look for its Receipt, and by the last it is through.
          if (steps === 0 || steps === 8) {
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

/**
 * A question that waited for the user as the Host ended, killed or stopped (#109): the next start leaves
 * it open, and its answer goes to the Harness as one message of the user's.
 */
import { assert, describe, it } from "@effect/vitest";
import { Clock, Deferred, Effect, Exit, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport } from "./harness-contract.ts";
import { Allow, OwnAnswer, PickedOptions, QuestionAnswers } from "./shapes.ts";
import type { RequestAnswer, SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import {
  inDatabase,
  newMessageId,
  newRequestId,
  onItsWay,
  refusalOf,
  savedOf,
} from "./test-support/client-requests.ts";
import {
  endsWithContinuations,
  goOn,
  goOnWithoutTheTasks,
  isOwed,
} from "./test-support/continuations.ts";
import { betweenTwoTries, hostNow, isConfirmed } from "./test-support/cut-turns.ts";
import { heldList } from "./test-support/held-list.ts";
import { killableHost } from "./test-support/host-process.ts";
import { messagesIn, queue, textsIn, waitingIn } from "./test-support/queues.ts";
import {
  asksAQuestion,
  asksAQuestionInATask,
  asksInItsTurn,
  asksThreeQuestions,
  asksTwoQuestions,
  backgroundTask,
  conversation,
  ended,
  endsOf,
  givenUpAtAStop,
  hostOfItsOwn,
  newSession,
  otherQuestionId,
  planRequestId,
  presentsAPlan,
  questionId,
  questionRequest,
  requestId,
  send,
  startsATask,
  subagentsQuestionId,
  taskId,
  thirdQuestionId,
  throwawayDataFolder,
  turnRequestId,
  untilEnded,
  untilSeen,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

type End = "killed" | "stopped";

const itemIn = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((item) => item.id === id);

const requestIn = (whole: WholeSession, id: SessionItemId) => {
  const item = itemIn(whole, id);
  return item?.content._tag === "HarnessRequest"
    ? { closing: item.closing, answer: item.content.request.answer }
    : assert.fail("The Session holds no such request.");
};

const open = { closing: null, answer: null };
const cancelled = { closing: "cancelled" as const, answer: null };
const interrupted = { closing: "interrupted" as const, answer: null };

/** A Session whose second Turn waits on the request `id` as its Host ends. */
const leftWaiting = Effect.fnUntraced(function* (
  end: End,
  {
    asks = asksAQuestion,
    id = questionId,
    queued = [],
    tellsAtTheStop,
  }: {
    readonly asks?: string;
    readonly id?: SessionItemId;
    readonly queued?: ReadonlyArray<string>;
    readonly tellsAtTheStop?: ReadonlyArray<HarnessReport>;
  } = {},
) {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  if (tellsAtTheStop !== undefined) {
    fixture.tellAtTheStopOnly(tellsAtTheStop);
  }
  const { client, endHost } =
    end === "killed"
      ? yield* Effect.map(killableHost(dataFolder, "theStreamAsItEnds"), (host) => ({
          client: host.client,
          endHost: Effect.asVoid(host.kill),
        }))
      : yield* Effect.map(hostOfItsOwn(fixture, dataFolder), (host) => ({
          client: host.client,
          endHost: host.stopHost,
        }));
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  yield* send(client, sessionId, asks);
  yield* untilWhole(client, sessionId, (whole) => itemIn(whole, id)?.closing === null);
  yield* Effect.forEach(queued, (text) => queue(client, sessionId, text));
  yield* endHost;
  return { dataFolder, sessionId };
});

const leftWaitingAndStarted = Effect.fnUntraced(function* (
  end: End,
  waiting: Parameters<typeof leftWaiting>[1] = {},
  fixture: WarmAdapterFixture = warmAdapterFixture(),
) {
  const left = yield* leftWaiting(end, waiting);
  // The killed Host ran on the real clock, the next one runs on the test's.
  yield* TestClock.setTime(yield* TestClock.withLive(Clock.currentTimeMillis));
  const { client, stopHost } = yield* hostOfItsOwn(fixture, left.dataFolder);
  return { ...left, client, fixture, stopHost };
});

const blueAndTwoFiles = new QuestionAnswers({
  answers: [
    new PickedOptions({ labels: ["Blue"] }),
    new PickedOptions({ labels: ["a.txt", "c.txt"] }),
  ],
});
const itsMessage =
  "DM Bench was restarted before I could answer. Here is what I say to each question now.\n\n" +
  "You asked: Which colour?\nMy answer: Blue\n\nYou asked: Which files?\nMy answer: a.txt, c.txt";

const inOwnWords = (words: string) =>
  new QuestionAnswers({ answers: [new OwnAnswer({ text: words })] });
const messageInOwnWords = (words: string) =>
  "DM Bench was restarted before I could answer. Here is what I say to it now.\n\n" +
  `You asked: Which colour?\nMy answer: ${words}`;

/** An answer to `questionId` whose second words the stand-in takes as its message. */
const blueAnd = (words: string) =>
  new QuestionAnswers({
    answers: [new PickedOptions({ labels: ["Blue"] }), new OwnAnswer({ text: words })],
  });

const answerWith = (
  client: HostClient,
  sessionId: SessionId,
  answer: RequestAnswer,
  { itemId = questionId, requestId = newRequestId() } = {},
) => client.AnswerRequest({ requestId, sessionId, itemId, answer });

const handedTo = ({ seen, starts }: WarmAdapterFixture) => [
  ...[...starts, ...seen.startTurns].map(({ message }) => message.text),
  ...seen.sentInto,
];

const untilHanded = (client: HostClient, fixture: WarmAdapterFixture, messages: number) =>
  untilSeen(client, () => handedTo(fixture).length === messages);

describe("a request that waited as the Host ended", { timeout: 60_000 }, () => {
  it.effect.each(["killed", "stopped"] as const)(
    "is open after the next start and the one after where it is a question, its Turn cut off (%s)",
    (end) =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, sessionId, stopHost } =
          yield* leftWaitingAndStarted(end);
        const first = yield* wholeOf(client, sessionId);
        yield* stopHost;
        const { client: again } = yield* hostOfItsOwn(fixture, dataFolder);
        const second = yield* wholeOf(again, sessionId);

        assert.deepStrictEqual(requestIn(first, questionId), open);
        assert.deepStrictEqual(endsOf(first), ["completed", "hostStopped"]);
        assert.deepStrictEqual(second, first);
        assert.deepStrictEqual(handedTo(fixture), []);
      }),
  );

  it.effect.each([
    ["killed", asksInItsTurn, turnRequestId],
    ["stopped", asksInItsTurn, turnRequestId],
    ["killed", presentsAPlan, planRequestId],
    ["stopped", presentsAPlan, planRequestId],
  ] as const)("is cancelled where it is a permission or a plan (%s, %s)", ([end, asks, id]) =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* leftWaitingAndStarted(end, { asks, id });
      const whole = yield* wholeOf(client, sessionId);
      const refused = yield* Effect.exit(
        answerWith(client, sessionId, new Allow({}), { itemId: id }),
      );

      assert.deepStrictEqual(requestIn(whole, id), cancelled);
      assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped"]);
      assert.strictEqual(refusalOf(refused), "requestNotOpen");
    }),
  );

  it.effect.each([
    ["killed", "cancelled", undefined],
    ["stopped", "cancelled", undefined],
    ["stopped", "failed", [backgroundTask("failed"), ended("interrupted")]],
  ] as const)(
    "is open after the next start where a Background Task's subagent asked it, the task cancelled unless the Harness told another end of it (%s, %s)",
    ([end, taskCloses, tellsAtTheStop]) =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* leftWaitingAndStarted(end, {
          asks: asksAQuestionInATask,
          id: subagentsQuestionId,
          ...(tellsAtTheStop === undefined ? null : { tellsAtTheStop }),
        });
        const before = yield* wholeOf(client, sessionId);
        yield* answerWith(client, sessionId, inOwnWords("Red."), { itemId: subagentsQuestionId });
        const after = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(requestIn(before, subagentsQuestionId), open);
        assert.strictEqual(itemIn(before, taskId)?.closing, taskCloses);
        assert.deepStrictEqual(endsOf(before), ["completed", "hostStopped"]);
        assert.deepStrictEqual(requestIn(after, subagentsQuestionId), {
          closing: "completed",
          answer: inOwnWords("Red."),
        });
        assert.deepStrictEqual(handedTo(fixture), [messageInOwnWords("Red.")]);
      }),
  );

  it.effect("is closed with its Background Task where the user stops the Turn", () =>
    Effect.gen(function* () {
      const { client } = yield* hostOfItsOwn(warmAdapterFixture());
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksAQuestionInATask);
      yield* untilWhole(
        client,
        sessionId,
        (whole) => itemIn(whole, subagentsQuestionId) !== undefined,
      );

      yield* client.StopTurn({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.deepStrictEqual(requestIn(whole, subagentsQuestionId), interrupted);
      assert.strictEqual(itemIn(whole, taskId)?.closing, "interrupted");
    }),
  );

  it.effect(
    "is cancelled, with its Background Task, where the Host stops before the Harness told the end of a Turn the user had stopped",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        fixture.holdTheStop();
        const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksAQuestionInATask);
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemIn(whole, subagentsQuestionId) !== undefined,
        );
        yield* client.StopTurn({ sessionId });
        yield* stopHost;
        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again, sessionId);

        assert.deepStrictEqual(requestIn(whole, subagentsQuestionId), cancelled);
        assert.strictEqual(itemIn(whole, taskId)?.closing, "cancelled");
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
      }),
  );

  const questionGivenUp = givenUpAtAStop(asksAQuestionInATask).slice(0, 1);
  it.effect.each([
    ["StopBackgroundTask", "the task's end", [backgroundTask("interrupted")], "interrupted"],
    ["StopAllBackgroundTasks", "the task's end", [backgroundTask("interrupted")], "interrupted"],
    ["StopBackgroundTask", "that it is given up", questionGivenUp, "cancelled"],
    ["StopBackgroundTask", "its Turn's end", [ended("interrupted")], "interrupted"],
  ] as const)(
    "is closed for good where the user had stopped its Background Task (%s), and the Harness tells %s alone as the Host stops",
    ([stop, , told, taskCloses]) =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksAQuestionInATask);
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemIn(whole, subagentsQuestionId) !== undefined,
        );
        yield* stop === "StopBackgroundTask"
          ? client.StopBackgroundTask({ sessionId, itemId: taskId })
          : client.StopAllBackgroundTasks({ sessionId });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTask"));
        const before = yield* wholeOf(client, sessionId);
        fixture.tellAtTheStopOnly(told);
        yield* stopHost;
        const next = warmAdapterFixture();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        const whole = yield* wholeOf(again, sessionId);
        const late = yield* Effect.exit(
          answerWith(again, sessionId, inOwnWords("Red."), { itemId: subagentsQuestionId }),
        );

        assert.deepStrictEqual(requestIn(before, subagentsQuestionId), open);
        assert.isNull(itemIn(before, taskId)?.closing);
        assert.deepStrictEqual(fixture.seen.inputs, ["StopTask", "StopTurn"]);
        assert.deepStrictEqual(requestIn(whole, subagentsQuestionId), interrupted);
        assert.strictEqual(itemIn(whole, taskId)?.closing, taskCloses);
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
        assert.strictEqual(refusalOf(late), "requestNotOpen");
        assert.deepStrictEqual(handedTo(next), []);
      }),
  );

  it.effect(
    "stays open where the user had stopped another Background Task of its Turn, and the Harness tells the Turn's end alone as the Host stops",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksAQuestionInATask);
        const [otherTask, otherCall] = [newMessageId(), newMessageId()];
        yield* Queue.offerAll(fixture.control, [
          backgroundTask(null, otherTask, otherCall),
          { ...questionRequest(otherQuestionId), subagent: { id: otherCall, parent: null } },
        ]);
        yield* untilWhole(
          client,
          sessionId,
          (whole) =>
            itemIn(whole, subagentsQuestionId) !== undefined &&
            itemIn(whole, otherQuestionId) !== undefined,
        );
        yield* client.StopBackgroundTask({ sessionId, itemId: otherTask });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTask"));
        fixture.tellAtTheStopOnly([ended("interrupted")]);
        yield* stopHost;
        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again, sessionId);

        assert.deepStrictEqual(requestIn(whole, otherQuestionId), interrupted);
        assert.strictEqual(itemIn(whole, otherTask)?.closing, "interrupted");
        assert.deepStrictEqual(requestIn(whole, subagentsQuestionId), open);
        assert.strictEqual(itemIn(whole, taskId)?.closing, "cancelled");
      }),
  );

  it.effect("is open after the next start where the user had stopped an earlier Turn", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);
      yield* client.StopTurn({ sessionId });
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, asksAQuestion);
      yield* untilWhole(client, sessionId, (whole) => itemIn(whole, questionId) !== undefined);
      yield* stopHost;
      const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const whole = yield* wholeOf(again, sessionId);

      assert.deepStrictEqual(requestIn(whole, questionId), open);
      assert.deepStrictEqual(endsOf(whole), ["interrupted", "hostStopped"]);
    }),
  );

  it.effect("is cancelled where the user had stopped its Turn", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* leftWaiting("killed");
      inDatabase(dataFolder, (db) =>
        db.exec("UPDATE turns SET stopping = 1 WHERE end_reason IS NULL"),
      );
      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);

      assert.deepStrictEqual(requestIn(yield* wholeOf(client, sessionId), questionId), cancelled);
    }),
  );
});

describe("the answer to a question a restart left open", { timeout: 60_000 }, () => {
  it.effect.each(["killed", "stopped"] as const)(
    "is saved on it and goes as one message with question and answer, in a new Turn on a new stream that resumes the Harness Conversation (%s)",
    (end) =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* leftWaitingAndStarted(end);

        yield* answerWith(client, sessionId, blueAndTwoFiles);
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(requestIn(whole, questionId), {
          closing: "completed",
          answer: blueAndTwoFiles,
        });
        assert.deepStrictEqual(
          fixture.starts.map(({ message, resume }) => [message.text, resume?.conversationId]),
          [[itsMessage, conversation]],
        );
        assert.deepStrictEqual(handedTo(fixture), [itsMessage]);
        assert.notInclude(fixture.seen.inputs, "AnswerRequest");
        assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped", "completed"]);
        assert.deepStrictEqual(textsIn(whole), ["Hello.", asksAQuestion, itsMessage]);
      }),
  );

  it.effect("goes once however often it is given, and another one is refused", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* leftWaitingAndStarted("stopped");
      const requestId = newRequestId();
      const give = answerWith(client, sessionId, blueAndTwoFiles, { requestId });

      const atOnce = yield* Effect.forEach(
        [give, give, answerWith(client, sessionId, blueAndTwoFiles)],
        Effect.exit,
        { concurrency: "unbounded" },
      );
      yield* untilEnded(client, sessionId, 3);
      const later = [
        yield* Effect.exit(give),
        yield* Effect.exit(answerWith(client, sessionId, blueAndTwoFiles)),
      ];
      const other = yield* Effect.exit(answerWith(client, sessionId, blueAnd("d.txt")));
      const whole = yield* wholeOf(client, sessionId);

      assert.isTrue([...atOnce, ...later].every(Exit.isSuccess));
      assert.strictEqual(refusalOf(other), "requestNotOpen");
      assert.deepStrictEqual(handedTo(fixture), [itsMessage]);
      assert.deepStrictEqual(textsIn(whole), ["Hello.", asksAQuestion, itsMessage]);
      assert.deepStrictEqual(requestIn(whole, questionId).answer, blueAndTwoFiles);
    }),
  );

  it.effect("starts its Turn past a held queue, which stays held", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* leftWaitingAndStarted("killed", {
        queued: ["Queued."],
      });
      const before = yield* wholeOf(client, sessionId);

      yield* answerWith(client, sessionId, blueAndTwoFiles);
      yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        [before, after].map(waitingIn),
        [before, after].map(() => ({ held: true, texts: ["Queued."] })),
      );
      assert.deepStrictEqual(handedTo(fixture), [itsMessage]);
    }),
  );

  it.effect("goes ahead of a message sent meanwhile, which waits in the queue until then", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* leftWaitingAndStarted("stopped");

      yield* send(client, sessionId, "Meanwhile.");
      yield* TestClock.adjust("1 minute");
      const meanwhile = yield* wholeOf(client, sessionId);
      const handedMeanwhile = handedTo(fixture);
      yield* answerWith(client, sessionId, blueAndTwoFiles);
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(waitingIn(meanwhile), { held: false, texts: ["Meanwhile."] });
      assert.deepStrictEqual(requestIn(meanwhile, questionId), open);
      assert.deepStrictEqual(handedMeanwhile, []);
      assert.deepStrictEqual(handedTo(fixture), [itsMessage, "Meanwhile."]);
      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
    }),
  );

  it.effect("is refused where the question does not offer it, and the question stays open", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* leftWaitingAndStarted("stopped");

      const refused = yield* Effect.forEach(
        [new Allow({}), inOwnWords("Red."), blueAnd("  ")],
        (answer) => Effect.exit(answerWith(client, sessionId, answer)),
      );
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        refused.map(refusalOf),
        refused.map(() => "answerNotOffered"),
      );
      assert.deepStrictEqual(requestIn(whole, questionId), open);
      assert.deepStrictEqual(handedTo(fixture), []);
    }),
  );

  it.effect(
    "is refused by a Host without a Harness, and taken under the same id by one with it",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* leftWaiting("stopped");
        const requestId = newRequestId();
        const { client: bare, stopHost } = yield* hostOfItsOwn(
          { module: { id: "bare" } },
          dataFolder,
        );
        const refused = yield* Effect.exit(
          answerWith(bare, sessionId, blueAndTwoFiles, { requestId }),
        );
        const kept = yield* wholeOf(bare, sessionId);
        yield* stopHost;

        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        yield* answerWith(client, sessionId, blueAndTwoFiles, { requestId });
        yield* untilEnded(client, sessionId, 3);

        assert.strictEqual(refusalOf(refused), "noTurnWaiting");
        assert.deepStrictEqual(requestIn(kept, questionId), open);
        assert.deepStrictEqual(handedTo(fixture), [itsMessage]);
      }),
  );

  it.effect(
    "is refused for good under an id whose first answer a Host without a Harness refused as not offered",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* leftWaiting("stopped");
        const requestId = newRequestId();
        const { client: bare, stopHost } = yield* hostOfItsOwn(
          { module: { id: "bare" } },
          dataFolder,
        );
        const notOffered = yield* Effect.exit(
          answerWith(bare, sessionId, inOwnWords("Red."), { requestId }),
        );
        yield* stopHost;

        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const corrected = yield* Effect.exit(
          answerWith(client, sessionId, blueAndTwoFiles, { requestId }),
        );
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(refusalOf(notOffered), "answerNotOffered");
        assert.strictEqual(refusalOf(corrected), "RequestIdUsed");
        assert.deepStrictEqual(requestIn(whole, questionId), open);
        assert.deepStrictEqual(handedTo(fixture), []);
      }),
  );

  it.effect("is saved with its message and its Receipt, or none of them is", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, sessionId } = yield* leftWaitingAndStarted("stopped");
      const requestId = newRequestId();
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER break_off BEFORE INSERT ON receipts
                 BEGIN SELECT RAISE(ABORT, 'The save breaks off.'); END`),
      );
      const brokenOff = yield* Effect.exit(
        answerWith(client, sessionId, blueAndTwoFiles, { requestId }),
      );
      const kept = yield* wholeOf(client, sessionId);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER break_off"));

      yield* answerWith(client, sessionId, blueAndTwoFiles, { requestId });
      yield* untilEnded(client, sessionId, 3);

      assert.isTrue(Exit.isFailure(brokenOff));
      assert.deepStrictEqual(requestIn(kept, questionId), open);
      assert.deepStrictEqual(textsIn(kept), ["Hello.", asksAQuestion]);
      assert.deepStrictEqual(handedTo(fixture), [itsMessage]);
    }),
  );

  it.effect("stays given over a kill before its message is handed over, which then waits", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* leftWaiting("killed");
      const requestId = newRequestId();
      const killed = yield* killableHost(dataFolder);
      yield* killed.holdTheListOf(sessionId);
      yield* answerWith(killed.client, sessionId, blueAndTwoFiles, { requestId });
      yield* killed.kill;

      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture, dataFolder);
      yield* answerWith(client, sessionId, blueAndTwoFiles, { requestId });
      yield* answerWith(client, sessionId, blueAndTwoFiles);
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(requestIn(whole, questionId).answer, blueAndTwoFiles);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: [itsMessage] });
      assert.deepStrictEqual(handedTo(fixture), []);
    }),
  );
});

describe("Stop on a question a restart left open", { timeout: 60_000 }, () => {
  it.effect("closes it with no answer and no message, and holds what was queued meanwhile", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* leftWaitingAndStarted("killed");
      yield* send(client, sessionId, "Meanwhile.");
      const before = yield* wholeOf(client, sessionId);

      yield* client.StopTurn({ sessionId });
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);
      const late = yield* Effect.exit(answerWith(client, sessionId, blueAndTwoFiles));
      const handedByTheStop = handedTo(fixture);
      yield* send(client, sessionId, "Go on.");
      yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(requestIn(after, questionId), cancelled);
      assert.deepStrictEqual(after.turns, before.turns);
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Meanwhile."] });
      assert.strictEqual(refusalOf(late), "requestNotOpen");
      assert.deepStrictEqual(handedByTheStop, []);
      assert.deepStrictEqual(handedTo(fixture), ["Go on.", "Meanwhile."]);
    }),
  );
});

/** Two questions left open, and the first answered with words of which its Turn is made. */
const firstOfTwoAnswered = Effect.fnUntraced(function* (
  words: string,
  fixture: WarmAdapterFixture = warmAdapterFixture(),
  queued: ReadonlyArray<string> = [],
) {
  const left = yield* leftWaitingAndStarted(
    "stopped",
    { asks: asksTwoQuestions, id: otherQuestionId, queued },
    fixture,
  );
  yield* answerWith(left.client, left.sessionId, blueAnd(words));
  yield* untilHanded(left.client, fixture, 1);
  return left;
});

const answerTheOther = (client: HostClient, sessionId: SessionId) =>
  answerWith(client, sessionId, inOwnWords("Red."), { itemId: otherQuestionId });

describe("two questions a restart left open", { timeout: 60_000 }, () => {
  it.effect("take one answer each: the first starts a Turn, the second goes into it", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* firstOfTwoAnswered(worksOn, undefined, [
        "Queued.",
      ]);
      const between = yield* untilWhole(client, sessionId, ({ turns }) => turns[2]?.end === null);

      yield* answerTheOther(client, sessionId);
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(requestIn(between, questionId).answer, blueAnd(worksOn));
      assert.deepStrictEqual(requestIn(between, otherQuestionId), open);
      assert.deepStrictEqual(requestIn(whole, otherQuestionId), {
        closing: "completed",
        answer: inOwnWords("Red."),
      });
      assert.deepStrictEqual(fixture.seen.sentInto, [messageInOwnWords("Red.")]);
      assert.strictEqual(fixture.seen.opened, 1);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Queued."] });
    }),
  );

  it.effect("take the second answer on the open stream once the first one's Turn has ended", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* firstOfTwoAnswered("Green.");
      yield* untilEnded(client, sessionId, 3);

      yield* answerTheOther(client, sessionId);
      yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(
        fixture.seen.startTurns.map(({ message }) => message.text),
        [messageInOwnWords("Red.")],
      );
      assert.strictEqual(fixture.seen.opened, 1);
    }),
  );

  it.effect.each([
    ["runs in another Permission Mode", worksOn],
    ["waits on a request of its own", asksInItsTurn],
  ] as const)("queue the second answer where the running Turn %s", ([, words]) =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* firstOfTwoAnswered(words);
      yield* untilWhole(client, sessionId, ({ turns }) => turns[2]?.end === null);
      if (words === worksOn) {
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      } else {
        yield* untilWhole(client, sessionId, (whole) => itemIn(whole, turnRequestId) !== undefined);
      }

      yield* answerTheOther(client, sessionId);
      const queued = yield* wholeOf(client, sessionId);
      if (words !== worksOn) {
        yield* answerWith(client, sessionId, new Allow({}), { itemId: turnRequestId });
      }
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(requestIn(queued, otherQuestionId).answer, inOwnWords("Red."));
      assert.deepStrictEqual(waitingIn(queued), {
        held: false,
        texts: [messageInOwnWords("Red.")],
      });
      assert.deepStrictEqual(handedTo(fixture).slice(1), [messageInOwnWords("Red.")]);
    }),
  );

  it.effect("queue the second answer where its Turn would end a Background Task, and hold it", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture(undefined, () => Effect.succeed(false));
      const { client, sessionId } = yield* firstOfTwoAnswered(startsATask, fixture);
      yield* untilEnded(client, sessionId, 3);

      yield* answerTheOther(client, sessionId);
      const whole = yield* untilWhole(client, sessionId, (shown) => shown.queue.held);

      assert.deepStrictEqual(requestIn(whole, otherQuestionId).answer, inOwnWords("Red."));
      assert.deepStrictEqual(
        whole.queue.messages.map(({ text, waitsForBackgroundTasks }) => [
          text,
          waitsForBackgroundTasks,
        ]),
        [[messageInOwnWords("Red."), true]],
      );
      assert.strictEqual(fixture.seen.ending, 0);
    }),
  );

  it.effect("are closed together by a Stop, with the Turn that runs beside one of them", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* firstOfTwoAnswered(worksOn);
      yield* untilWhole(client, sessionId, ({ turns }) => turns[2]?.end === null);

      yield* client.StopTurn({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(requestIn(whole, otherQuestionId), cancelled);
      assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped", "interrupted"]);
    }),
  );

  it.effect("keep an ordinary message in the queue while one of them is open", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, sessionId } = yield* firstOfTwoAnswered("Green.");
      yield* untilEnded(client, sessionId, 3);

      const itemId = newMessageId();
      yield* client.SendMessage({ sessionId, itemId, text: "Meanwhile." });
      yield* TestClock.adjust("1 minute");
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: ["Meanwhile."] });
      assert.strictEqual(handedTo(fixture).length, 1);
      assert.strictEqual(savedOf(dataFolder, itemId).messages, 0);
      assert.strictEqual(messagesIn(whole).length, 3);
    }),
  );
});

const itsQueuedAnswer = messageInOwnWords("Red.");

/** The first answer's Turn runs in another Permission Mode than the Session is set to by now. */
const runningInAnotherMode = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
) {
  yield* untilWhole(client, sessionId, ({ turns }) => turns[2]?.end === null);
  yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
});

/** As `firstOfTwoAnswered`, with a message in the held queue and the second answer queued behind it. */
const secondAnswerQueued = Effect.gen(function* () {
  const left = yield* firstOfTwoAnswered(worksOn, undefined, ["Queued."]);
  yield* runningInAnotherMode(left.client, left.sessionId);
  yield* answerTheOther(left.client, left.sessionId);
  return { ...left, queued: yield* wholeOf(left.client, left.sessionId) };
});

const bothHeld = { held: true, texts: ["Queued.", itsQueuedAnswer] };

describe("an answer queued behind a held message", { timeout: 60_000 }, () => {
  it.effect("goes out as the Turn before it ends, and the message stays in the paused queue", () =>
    Effect.gen(function* () {
      const { client, fixture, queued, sessionId } = yield* secondAnswerQueued;

      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilEnded(client, sessionId, 4);
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);
      yield* client.ResumeQueue({ sessionId });
      const resumed = yield* untilEnded(client, sessionId, 5);

      assert.deepStrictEqual(waitingIn(queued), bothHeld);
      assert.deepStrictEqual(endsOf(after).slice(2), ["completed", "completed"]);
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Queued."] });
      assert.deepStrictEqual(handedTo(fixture).slice(1), [itsQueuedAnswer, "Queued."]);
      assert.deepStrictEqual(waitingIn(resumed), { held: false, texts: [] });
    }),
  );

  it.effect("waits in a queue that is not paused once that message is removed", () =>
    Effect.gen(function* () {
      const { client, fixture, queued, sessionId } = yield* secondAnswerQueued;
      const [message] = queued.queue.messages;
      yield* client.RemoveQueuedMessage({
        sessionId,
        messageId: message?.id ?? assert.fail("Nothing is queued."),
      });
      const alone = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(waitingIn(alone), { held: false, texts: [itsQueuedAnswer] });
      assert.deepStrictEqual(handedTo(fixture).slice(1), [itsQueuedAnswer]);
    }),
  );

  it.effect.each(["the user stops", "fails"] as const)(
    "is held with it where %s the Turn before it",
    (how) =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* secondAnswerQueued;

        yield* how === "fails"
          ? Queue.offer(fixture.control, ended("failed"))
          : client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 minute");
        const after = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(endsOf(after).slice(2), [
          how === "fails" ? "failed" : "interrupted",
        ]);
        assert.deepStrictEqual(waitingIn(after), bothHeld);
        assert.strictEqual(handedTo(fixture).length, 1);
      }),
  );

  it.effect("is neither saved nor sent where the user stopped that Turn before", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* firstOfTwoAnswered(worksOn, undefined, [
        "Queued.",
      ]);
      yield* runningInAnotherMode(client, sessionId);
      fixture.holdTheStop();
      yield* client.StopTurn({ sessionId });
      const refused = yield* Effect.exit(answerTheOther(client, sessionId));
      yield* Queue.offer(fixture.control, "stopEnds");
      yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);

      assert.strictEqual(refusalOf(refused), "requestNotOpen");
      assert.deepStrictEqual(requestIn(after, otherQuestionId), cancelled);
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Queued."] });
      assert.strictEqual(handedTo(fixture).length, 1);
    }),
  );

  it.effect("is held with it where its question is still open as the Turn is being stopped", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, sessionId } = yield* firstOfTwoAnswered(
        worksOn,
        undefined,
        ["Queued."],
      );
      fixture.holdTheStop();
      yield* client.StopTurn({ sessionId });
      inDatabase(dataFolder, (db) =>
        db.prepare("UPDATE session_items SET closing = NULL WHERE id = ?").run(otherQuestionId),
      );
      yield* answerTheOther(client, sessionId);
      yield* Queue.offer(fixture.control, "stopEnds");
      yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 minute");

      assert.deepStrictEqual(waitingIn(yield* wholeOf(client, sessionId)), bothHeld);
      assert.strictEqual(handedTo(fixture).length, 1);
    }),
  );

  it.effect.each([
    ["with the message", ["Queued.", itsQueuedAnswer]],
    ["by itself, the message removed before", [itsQueuedAnswer]],
    ["right after that Turn's end", ["Queued.", itsQueuedAnswer]],
  ] as const)("is held after a kill %s", ([when, texts]) =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* leftWaiting("stopped", {
        asks: asksTwoQuestions,
        id: otherQuestionId,
        queued: ["Queued."],
      });
      const killed = yield* killableHost(dataFolder);
      yield* answerWith(killed.client, sessionId, blueAnd(worksOn));
      const running = messagesIn(yield* wholeOf(killed.client, sessionId)).at(-1);
      yield* untilSeen(
        killed.client,
        isConfirmed(dataFolder, running?.id ?? assert.fail("None was sent.")),
      );
      yield* runningInAnotherMode(killed.client, sessionId);
      yield* answerTheOther(killed.client, sessionId);
      const [message] = (yield* wholeOf(killed.client, sessionId)).queue.messages;
      if (texts.length === 1 && message !== undefined) {
        yield* killed.client.RemoveQueuedMessage({ sessionId, messageId: message.id });
      }
      const before = yield* wholeOf(killed.client, sessionId);
      yield* killed.kill;
      const turnEnded = when === "right after that Turn's end";
      if (turnEnded) {
        inDatabase(dataFolder, (db) =>
          db.exec(`UPDATE turns SET end_reason = 'completed', ended_at = started_at
                     WHERE end_reason IS NULL;
                   UPDATE session_items SET closing = 'completed' WHERE closing IS NULL;
                   DELETE FROM owed_work`),
        );
      }

      const fixture = warmAdapterFixture();
      const { client } = yield* hostNow(fixture, dataFolder);
      const first = before.queue.messages[0] ?? assert.fail("Nothing is queued.");
      // A change of the queue has the Host look for the next message to take.
      yield* client.EditQueuedMessage({
        requestId: newRequestId(),
        sessionId,
        messageId: first.id,
        text: first.text,
        images: [],
      });
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(before), { held: texts.length > 1, texts: [...texts] });
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: [...texts] });
      assert.deepStrictEqual(
        endsOf(after).slice(2),
        turnEnded ? ["completed"] : ["hostStopped", "completed"],
      );
      assert.deepStrictEqual(handedTo(fixture), turnEnded ? [] : [goOn]);
    }),
  );
});

/** Of three questions left open, the first answered, its Turn running in another Permission Mode. */
const firstOfThreeAnswered = Effect.fnUntraced(function* (queued: ReadonlyArray<string>) {
  const left = yield* leftWaitingAndStarted("stopped", {
    asks: asksThreeQuestions,
    id: thirdQuestionId,
    queued,
  });
  yield* answerWith(left.client, left.sessionId, blueAnd(worksOn));
  yield* untilHanded(left.client, left.fixture, 1);
  yield* runningInAnotherMode(left.client, left.sessionId);
  return left;
});

describe("an answer queued while a third question is open", { timeout: 60_000 }, () => {
  it.effect.each([
    ["paused before", true],
    ["sent before it", false],
    ["sent after it", false],
    ["paused before and resumed after it", false],
  ] as const)(
    "goes out as the Turn before it ends, and an ordinary message %s waits on",
    ([when, held]) =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* firstOfThreeAnswered(
          when.startsWith("paused") ? ["Meanwhile."] : [],
        );
        if (when === "sent before it") {
          yield* send(client, sessionId, "Meanwhile.");
        }
        yield* answerTheOther(client, sessionId);
        if (when === "sent after it") {
          yield* send(client, sessionId, "Meanwhile.");
        }
        if (when === "paused before and resumed after it") {
          yield* client.ResumeQueue({ sessionId });
        }
        const waiting = yield* wholeOf(client, sessionId);

        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 4);
        yield* TestClock.adjust("1 minute");
        const after = yield* wholeOf(client, sessionId);
        const handedByThen = handedTo(fixture).slice(1);
        const goesLast = held ? [] : ["Meanwhile."];
        yield* answerWith(client, sessionId, inOwnWords("Green."), { itemId: thirdQuestionId });
        yield* untilEnded(client, sessionId, 5 + goesLast.length);

        assert.sameMembers(waitingIn(waiting).texts, ["Meanwhile.", itsQueuedAnswer]);
        assert.deepStrictEqual(handedByThen, [itsQueuedAnswer]);
        assert.deepStrictEqual(requestIn(after, thirdQuestionId), open);
        assert.deepStrictEqual(waitingIn(after), { held, texts: ["Meanwhile."] });
        assert.deepStrictEqual(handedTo(fixture).slice(2), [
          messageInOwnWords("Green."),
          ...goesLast,
        ]);
      }),
  );

  it.effect.each([
    ["a permission", "asks", requestId, new Allow({})],
    ["a question", questionRequest(subagentsQuestionId), subagentsQuestionId, inOwnWords("Blue.")],
  ] as const)(
    "waits while a Background Task's subagent waits on %s of its own, its Turn ended",
    ([, asks, itemId, answer]) =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* firstOfThreeAnswered([]);
        fixture.takeAnswersClosingNothing();
        yield* Queue.offerAll(fixture.control, [backgroundTask(null), asks]);
        yield* untilWhole(client, sessionId, (whole) => itemIn(whole, itemId) !== undefined);
        yield* answerTheOther(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 minute");
        const waiting = yield* wholeOf(client, sessionId);
        const handedMeanwhile = handedTo(fixture).slice(1);

        yield* answerWith(client, sessionId, answer, { itemId });
        const whole = yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual(requestIn(waiting, itemId), open);
        assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: [itsQueuedAnswer] });
        assert.deepStrictEqual(handedMeanwhile, []);
        assert.deepStrictEqual(handedTo(fixture).slice(1), [itsQueuedAnswer]);
        assert.deepStrictEqual(requestIn(whole, thirdQuestionId), open);
      }),
  );
});

describe("an answer given after the Turn before it ended", { timeout: 60_000 }, () => {
  it.effect.each([
    ["a permission", "asks", requestId, new Allow({})],
    ["a question", questionRequest(subagentsQuestionId), subagentsQuestionId, inOwnWords("Blue.")],
  ] as const)(
    "waits while a Background Task's subagent of that Turn waits on %s, then goes past a paused message and a third question",
    ([, asks, itemId, answer]) =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, sessionId } = yield* firstOfThreeAnswered([
          "Meanwhile.",
        ]);
        fixture.takeAnswersClosingNothing();
        yield* Queue.offerAll(fixture.control, [backgroundTask(null), asks]);
        yield* untilWhole(client, sessionId, (whole) => itemIn(whole, itemId) !== undefined);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 3);

        const requestOfTheAnswer = newRequestId();
        yield* answerWith(client, sessionId, inOwnWords("Red."), {
          itemId: otherQuestionId,
          requestId: requestOfTheAnswer,
        });
        yield* TestClock.adjust("1 minute");
        const waiting = yield* wholeOf(client, sessionId);
        const receipts = receiptsOf(dataFolder, requestOfTheAnswer);
        const handedMeanwhile = handedTo(fixture).slice(1);
        yield* answerWith(client, sessionId, answer, { itemId });
        yield* untilEnded(client, sessionId, 4);
        yield* TestClock.adjust("1 minute");
        const after = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(requestIn(waiting, itemId), open);
        assert.deepStrictEqual(requestIn(waiting, otherQuestionId).answer, inOwnWords("Red."));
        assert.deepStrictEqual(receipts, ["accepted"]);
        assert.deepStrictEqual(waitingIn(waiting), {
          held: true,
          texts: ["Meanwhile.", itsQueuedAnswer],
        });
        assert.deepStrictEqual(handedMeanwhile, []);
        assert.deepStrictEqual(handedTo(fixture).slice(1), [itsQueuedAnswer]);
        assert.deepStrictEqual(requestIn(after, thirdQuestionId), open);
        assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Meanwhile."] });
      }),
  );
});

/** The second answer on its way while the open stream is asked whether it takes its Turn. */
const secondAnswerAsking = Effect.fnUntraced(function* () {
  const answersTheHost = yield* Deferred.make<boolean>();
  const fixture = warmAdapterFixture(undefined, () => Deferred.await(answersTheHost));
  const left = yield* firstOfTwoAnswered("Green.", fixture);
  yield* untilEnded(left.client, left.sessionId, 3);
  const requestId = newRequestId();
  const answering = yield* onItsWay(
    left.client,
    answerWith(left.client, left.sessionId, inOwnWords("Red."), {
      itemId: otherQuestionId,
      requestId,
    }),
  );
  yield* untilSeen(left.client, () => fixture.seen.asked.length === 1);
  return {
    ...left,
    answering,
    requestId,
    streamAnswers: Deferred.succeed(answersTheHost, true),
  };
});

const receiptsOf = (dataFolder: string, requestId: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT outcome FROM receipts WHERE request_id = ?").all(requestId),
  ).map((row) => row["outcome"]);

describe("an answer that waits for the open stream's word", { timeout: 60_000 }, () => {
  it.effect("keeps its id from another request, and finishes with its Receipt", () =>
    Effect.gen(function* () {
      const { answering, client, dataFolder, fixture, requestId, sessionId, streamAnswers } =
        yield* secondAnswerAsking();

      const other = yield* Effect.exit(
        answerWith(client, sessionId, inOwnWords("Yellow."), {
          itemId: otherQuestionId,
          requestId,
        }),
      );
      const meanwhile = yield* wholeOf(client, sessionId);
      yield* streamAnswers;
      const answered = yield* Fiber.join(answering);
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.strictEqual(refusalOf(other), "RequestIdUsed");
      assert.deepStrictEqual(requestIn(meanwhile, otherQuestionId), open);
      assert.isTrue(Exit.isSuccess(answered));
      assert.deepStrictEqual(requestIn(whole, otherQuestionId).answer, inOwnWords("Red."));
      assert.deepStrictEqual(handedTo(fixture).slice(1), [messageInOwnWords("Red.")]);
      assert.deepStrictEqual(receiptsOf(dataFolder, requestId), ["accepted"]);
    }),
  );

  it.effect("is refused where a Stop comes first, which leaves no message of it", () =>
    Effect.gen(function* () {
      const { answering, client, dataFolder, fixture, requestId, sessionId, streamAnswers } =
        yield* secondAnswerAsking();
      const before = yield* wholeOf(client, sessionId);

      yield* client.StopTurn({ sessionId });
      yield* streamAnswers;
      const refused = yield* Fiber.join(answering);
      yield* TestClock.adjust("1 minute");
      const after = yield* wholeOf(client, sessionId);

      assert.strictEqual(refusalOf(refused), "requestNotOpen");
      assert.deepStrictEqual(requestIn(after, otherQuestionId), cancelled);
      assert.deepStrictEqual(textsIn(after), textsIn(before));
      assert.deepStrictEqual(after.queue.messages, []);
      assert.strictEqual(handedTo(fixture).length, 1);
      assert.deepStrictEqual(receiptsOf(dataFolder, requestId), ["refused"]);
    }),
  );

  it.effect("is not saved where the Host stops first, and goes once under its id afterwards", () =>
    Effect.gen(function* () {
      const { answering, dataFolder, fixture, requestId, sessionId, stopHost } =
        yield* secondAnswerAsking();

      yield* stopHost;
      const refused = yield* Fiber.join(answering);
      const kept = receiptsOf(dataFolder, requestId);
      const next = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(next, dataFolder);
      const before = yield* wholeOf(client, sessionId);
      yield* answerWith(client, sessionId, inOwnWords("Red."), {
        itemId: otherQuestionId,
        requestId,
      });
      yield* untilEnded(client, sessionId, 4);

      assert.isTrue(Exit.isFailure(refused));
      assert.deepStrictEqual(kept, []);
      assert.deepStrictEqual(requestIn(before, otherQuestionId), open);
      assert.strictEqual(messagesIn(before).length, 3);
      assert.deepStrictEqual(before.queue.messages, []);
      assert.strictEqual(handedTo(fixture).length, 1);
      assert.deepStrictEqual(handedTo(next), [messageInOwnWords("Red.")]);
    }),
  );
});

/**
 * A Session whose third Turn runs as its Host stops cleanly, while the subagent of a Background Task that
 * its second Turn began waits on a question or a permission.
 */
const leftRunningBesideASubagent = Effect.fnUntraced(function* (asks: "question" | "permission") {
  const dataFolder = yield* throwawayDataFolder;
  const fixture = warmAdapterFixture();
  const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, "Hello.");
  yield* untilEnded(client, sessionId, 1);
  yield* send(client, sessionId, startsATask);
  yield* untilEnded(client, sessionId, 2);
  const running = yield* send(client, sessionId, worksOn);
  yield* untilSeen(client, isConfirmed(dataFolder, running));
  const [id, request] =
    asks === "question"
      ? ([subagentsQuestionId, questionRequest(subagentsQuestionId)] as const)
      : ([requestId, "asks"] as const);
  yield* Queue.offer(fixture.control, request);
  yield* untilWhole(client, sessionId, (whole) => itemIn(whole, id)?.closing === null);
  if (asks === "question") {
    fixture.tellAtTheStopOnly([...givenUpAtAStop(asksAQuestionInATask), ended("interrupted")]);
  }
  yield* stopHost;
  return { dataFolder, id, sessionId };
});

/** A Session whose third Turn, on the answer of the first of two questions, runs as its Host is killed. */
const leftRunningBesideAQuestion = Effect.gen(function* () {
  const { dataFolder, sessionId } = yield* leftWaiting("stopped", {
    asks: asksTwoQuestions,
    id: otherQuestionId,
  });
  const { client, kill } = yield* killableHost(dataFolder);
  yield* answerWith(client, sessionId, blueAnd(worksOn));
  const running = messagesIn(yield* wholeOf(client, sessionId)).at(-1);
  yield* untilSeen(client, isConfirmed(dataFolder, running?.id ?? assert.fail("None was sent.")));
  yield* kill;
  return { dataFolder, id: otherQuestionId, sessionId };
});

const leftOnItsQuestion = (end: End) =>
  Effect.map(leftWaiting(end, { asks: asksAQuestionInATask, id: subagentsQuestionId }), (left) => ({
    ...left,
    id: subagentsQuestionId,
  }));

describe("a cut Turn beside a request a restart found open", { timeout: 60_000 }, () => {
  it.effect.each([
    ["it asked itself, after a kill", leftOnItsQuestion("killed"), 2],
    ["it asked itself, after a clean stop", leftOnItsQuestion("stopped"), 2],
    ["of an earlier Turn's subagent", leftRunningBesideASubagent("question"), 3],
    ["of an earlier Turn, after a kill", leftRunningBesideAQuestion, 3],
  ] as const)(
    "does not go on past a question %s, whose answer starts the next Turn",
    ([, cut, turns]) =>
      Effect.gen(function* () {
        const { dataFolder, id, sessionId } = yield* cut;
        const fixture = warmAdapterFixture();
        const { client } = yield* hostNow(fixture, dataFolder);
        yield* TestClock.adjust("10 minutes");
        const waiting = yield* wholeOf(client, sessionId);
        const [handedBefore, owed] = [handedTo(fixture), isOwed(dataFolder, sessionId)];
        yield* answerWith(client, sessionId, inOwnWords("Red."), { itemId: id });
        const answered = yield* untilEnded(client, sessionId, turns + 1);
        yield* TestClock.adjust("10 minutes");
        yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(requestIn(waiting, id), open);
        assert.strictEqual(endsOf(waiting).at(-1), "hostStopped");
        assert.lengthOf(waiting.turns, turns);
        assert.deepStrictEqual([handedBefore, owed], [[], false]);
        assert.deepStrictEqual(endsOf(answered), [...endsOf(waiting), "completed"]);
        assert.deepStrictEqual(handedTo(fixture), [messageInOwnWords("Red.")]);
        assert.deepStrictEqual(
          fixture.starts.map(({ resume }) => resume?.conversationId),
          [conversation],
        );
      }),
  );

  it.effect("goes on past an earlier Turn's permission, which that start cancels", () =>
    Effect.gen(function* () {
      const { dataFolder, id, sessionId } = yield* leftRunningBesideASubagent("permission");
      const fixture = warmAdapterFixture();
      const { client } = yield* hostNow(fixture, dataFolder);
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(requestIn(whole, id), cancelled);
      assert.deepStrictEqual(handedTo(fixture), [goOnWithoutTheTasks]);
    }),
  );

  it.effect("goes on no more once an answer comes between two of its tries", () =>
    Effect.gen(function* () {
      const { dataFolder, id, sessionId } = yield* leftRunningBesideASubagent("question");
      const close = (closing: "cancelled" | null) =>
        inDatabase(dataFolder, (db) =>
          db.prepare("UPDATE session_items SET closing = ? WHERE id = ?").run(closing, id),
        );
      close("cancelled");
      const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
      close(null);
      yield* answerWith(client, sessionId, inOwnWords("Red."), { itemId: id });
      const whole = yield* untilEnded(client, sessionId, 5);
      yield* TestClock.adjust("10 minutes");
      yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(endsWithContinuations(whole).slice(2), [
        "hostStopped",
        "goes on: interrupted",
        "completed",
      ]);
      assert.strictEqual(textsIn(whole).at(-1), messageInOwnWords("Red."));
      assert.lengthOf(asked, 1);
      assert.isFalse(isOwed(dataFolder, sessionId));
    }),
  );
});

describe(
  "a Stop right after the answer, before its message is handed over",
  { timeout: 60_000 },
  () => {
    it.effect("leaves the answer, one message and one Receipt, and the Harness gets nothing", () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* leftWaiting("stopped", { queued: ["Queued."] });
        const list = heldList();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(
          { module: { ...fixture.module, owedWork: [list.kind] } },
          dataFolder,
        );
        list.hold(dataFolder, sessionId);
        const requestId = newRequestId();

        yield* answerWith(client, sessionId, blueAndTwoFiles, { requestId });
        const answered = yield* wholeOf(client, sessionId);
        const handedBefore = handedTo(fixture);
        yield* client.StopTurn({ sessionId });
        yield* list.letGo;
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* answerWith(client, sessionId, blueAndTwoFiles, { requestId });
        yield* TestClock.adjust("1 minute");
        const after = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(textsIn(answered), ["Hello.", asksAQuestion, itsMessage]);
        assert.isNull(answered.turns[2]?.end);
        assert.deepStrictEqual(handedBefore, []);
        assert.deepStrictEqual(requestIn(whole, questionId), {
          closing: "completed",
          answer: blueAndTwoFiles,
        });
        assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped", "interrupted"]);
        assert.deepStrictEqual(textsIn(after), textsIn(answered));
        assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Queued."] });
        assert.deepStrictEqual(handedTo(fixture), []);
        assert.deepStrictEqual(receiptsOf(dataFolder, requestId), ["accepted"]);
      }),
    );
  },
);

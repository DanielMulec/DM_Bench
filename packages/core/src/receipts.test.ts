import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Exit, Fiber, Option, Queue, Schema, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { onTestFinished, vi } from "vite-plus/test";

import { askAgainOnceBack } from "./client/asking-again.ts";
import { Asker, linkToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { RunningHost } from "./host.ts";
import {
  Allow,
  Approve,
  ClientRequestId,
  Deny,
  KeepPlanning,
  ProjectId,
  SessionId,
  SessionItemId,
} from "./shapes.ts";
import type { ListUpdate, ProjectWithSessions, SessionItem, WholeSession } from "./shapes.ts";
import {
  inDatabase,
  newMessageId,
  newRequestId,
  onItsWay,
  refusalOf,
} from "./test-support/client-requests.ts";
import { killableHost } from "./test-support/host-process.ts";
import { settingsOf, untilDeclared } from "./test-support/settings.ts";
import {
  access,
  asksInTheBackground,
  connect,
  endsOf,
  hostOfItsOwn,
  latePlanRequestId,
  newSession,
  planRequestId,
  presentsAPlan,
  presentsAPlanTakenLate,
  requestId as openRequest,
  send,
  startsATask,
  taskId,
  throwawayDataFolder,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const twice = <A, E>(ask: () => Effect.Effect<A, E>) =>
  Effect.all([Effect.exit(ask()), Effect.exit(ask())]);

const openTestHost = Effect.fnUntraced(function* (
  fixture: WarmAdapterFixture = warmAdapterFixture(),
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, host } = yield* hostOfItsOwn(fixture, dataFolder);
  return { client, dataFolder, fixture, host };
});

const messagesOf = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "UserMessage" ? [item.content.text] : []));

const modeOf = (whole: WholeSession) => whole.turns[0]?.permissionMode;

const listOf = (client: HostClient) =>
  client.OpenList().pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((head): ReadonlyArray<ProjectWithSessions> =>
      head._tag === "WholeList" ? head.projects : assert.fail(head._tag),
    ),
  );

const rowsOf = (client: HostClient) =>
  Effect.map(listOf(client), (projects) => projects.flatMap(({ sessions }) => sessions));

const receiptsIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT request_id, session_id, project_id, kind, turn_id FROM receipts")
      .all()
      .map((row) => ({ ...row })),
  );

/** Fails every write that leaves a Turn's Permission Mode not known. */
const refuseATurnWithNoMode = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.exec(`CREATE TRIGGER no_mode BEFORE UPDATE ON turns WHEN NEW.permission_mode IS NULL
             BEGIN SELECT RAISE(ABORT, 'No Turn loses its mode.'); END`),
  );

const untilItem = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  item: SessionItemId,
  is: (item: SessionItem) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (whole.items.some((found) => found.id === item && is(found))) {
      return whole;
    }
  }
  return assert.fail("The Session Item did not come to stand as waited for.");
});

const untilOpen = (client: HostClient, sessionId: SessionId, item: SessionItemId) =>
  untilItem(client, sessionId, item, ({ closing }) => closing === null);

const untilClosed = (client: HostClient, sessionId: SessionId, item: SessionItemId) =>
  untilItem(client, sessionId, item, ({ closing }) => closing !== null);

/**
 * Sends one more message and waits for the end of its Turn, the Session's `turns`th: the stand-in
 * reads what it is handed on a stream in order, so it has read all that was handed there before.
 */
const untilAllIsRead = (client: HostClient, sessionId: SessionId, turns: number) =>
  Effect.andThen(send(client, sessionId, "The last one."), untilEnded(client, sessionId, turns));

/** Has the WebSockets opened from now on close right after the named request, the first times. */
const closeAfter = (request: string, times: number) => {
  const seen = { sent: 0 };
  const Native = globalThis.WebSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends Native {
      override send(data: Parameters<WebSocket["send"]>[0]) {
        super.send(data);
        if (typeof data === "string" && data.includes(`"${request}"`)) {
          seen.sent += 1;
          if (seen.sent <= times) {
            this.close();
          }
        }
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  return seen;
};

const FrameId = Schema.Union([Schema.String, Schema.Finite]);
const Frame = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    id: Schema.optionalKey(FrameId),
    tag: Schema.optionalKey(Schema.String),
    requestId: Schema.optionalKey(FrameId),
  }),
);

/** The ids under which the named request went out. */
const idsOf = (frames: ReadonlyArray<typeof Frame.Type>, name: string) =>
  frames.flatMap(({ id, tag }) => (tag === name && id !== undefined ? [String(id)] : []));

/**
 * Has the WebSockets opened from now on note what they send, and gives the newest of them. The
 * answer to a request of the name `unanswered` does not arrive.
 */
const notingFrames = (unanswered?: string) => {
  const frames: Array<typeof Frame.Type> = [];
  const sockets: Array<WebSocket> = [];
  const Native = globalThis.WebSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends Native {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args);
        sockets.push(this);
        this.addEventListener("message", (event) => {
          const { _tag, requestId } = Schema.decodeUnknownSync(Frame)(event.data);
          const isAnswer = _tag === "Exit" && unanswered !== undefined;
          if (isAnswer && idsOf(frames, unanswered).includes(String(requestId))) {
            event.stopImmediatePropagation();
          }
        });
      }

      override send(data: Parameters<WebSocket["send"]>[0]) {
        super.send(data);
        frames.push(Schema.decodeUnknownSync(Frame)(data));
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  return { frames, newest: () => sockets.at(-1) ?? assert.fail("No WebSocket was opened.") };
};

const calledBackOf = (frames: ReadonlyArray<typeof Frame.Type>, name: string) => {
  const sent = idsOf(frames, name);
  const calledBack = frames.filter(
    ({ _tag, requestId }) => _tag === "Interrupt" && sent.includes(String(requestId)),
  );
  return { sent: sent.length, calledBack: calledBack.length };
};

const handed = (fixture: WarmAdapterFixture, input: string) =>
  fixture.seen.inputs.filter((seen) => seen === input).length;

describe("a Client Request that arrives twice under one id", () => {
  it.effect("a message is one message, handed over once, whether or not a Turn runs", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const first = { sessionId, itemId: newMessageId(), text: worksOn };
      const into = { sessionId, itemId: newMessageId(), text: "And this." };

      const started = yield* twice(() => client.SendMessage(first));
      yield* untilTurns(client, sessionId, 1);
      const intoTheTurn = yield* twice(() => client.SendMessage(into));
      const whole = yield* untilEnded(client, sessionId, 1);
      yield* untilAllIsRead(client, sessionId, 2);

      assert.isTrue([...started, ...intoTheTurn].every(Exit.isSuccess));
      assert.deepStrictEqual(messagesOf(whole), [worksOn, "And this."]);
      assert.strictEqual(whole.turns.length, 1);
      assert.strictEqual(fixture.starts.length, 1);
      assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage", "StartTurn The last one."]);
    }),
  );

  it.effect(
    "a message whose connection is lost each time it went out is one message, handed over once",
    () =>
      Effect.gen(function* () {
        const { dataFolder, fixture, host } = yield* openTestHost();
        const closings = closeAfter("SendMessage", 2);
        const { client, connectionOpen } = yield* TestClock.withLive(
          linkToHost({ url: host.url, access }),
        );
        const sessionId = yield* newSession(client);
        const itemId = newMessageId();

        const asked = yield* askAgainOnceBack({
          ask: client.SendMessage({ sessionId, itemId, text: worksOn }),
          connectionOpen,
        }).pipe(Effect.exit, TestClock.withLive);
        const timesSent = closings.sent;
        yield* TestClock.withLive(untilTurns(client, sessionId, 1));
        const whole = yield* untilAllIsRead(client, sessionId, 1);

        assert.isTrue(Exit.isSuccess(asked));
        assert.strictEqual(timesSent, 3);
        assert.deepStrictEqual(messagesOf(whole), [worksOn, "The last one."]);
        assert.strictEqual(fixture.starts.length, 1);
        assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage"]);
        assert.strictEqual(
          receiptsIn(dataFolder).filter((receipt) => receipt["request_id"] === itemId).length,
          1,
        );
      }),
  );

  it.effect(
    "a message that arrives three times, each time answered, is one, handed over once",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture } = yield* openTestHost();
        const sessionId = yield* newSession(client);
        const message = { sessionId, itemId: newMessageId(), text: worksOn };

        const answers = yield* Effect.forEach([1, 2, 3], () =>
          Effect.exit(client.SendMessage(message)),
        );
        yield* untilTurns(client, sessionId, 1);
        const whole = yield* untilAllIsRead(client, sessionId, 1);

        assert.deepStrictEqual(answers, [Exit.void, Exit.void, Exit.void]);
        assert.deepStrictEqual(messagesOf(whole), [worksOn, "The last one."]);
        assert.strictEqual(fixture.starts.length, 1);
        assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage"]);
        assert.strictEqual(
          receiptsIn(dataFolder).filter((receipt) => receipt["request_id"] === message.itemId)
            .length,
          1,
        );
      }),
  );

  it.effect("a message whose two requests arrive together is one message, handed over once", () =>
    Effect.gen(function* () {
      const answers = yield* Queue.unbounded<boolean>();
      const { client, fixture } = yield* openTestHost(
        warmAdapterFixture(0, () => Queue.take(answers)),
      );
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const message = { sessionId, itemId: newMessageId(), text: "Hello again." };

      const both = yield* Effect.forkChild(
        Effect.all([client.SendMessage(message), client.SendMessage(message)], {
          concurrency: "unbounded",
        }),
      );
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      yield* Queue.offer(answers, true);
      yield* Fiber.join(both);
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(messagesOf(whole), ["Hello.", "Hello again."]);
      assert.strictEqual(handed(fixture, "StartTurn Hello again."), 1);
      assert.strictEqual(fixture.seen.asked.length, 1);
    }),
  );

  it.effect("a Stop asked again while the Session's next Turn runs does not stop that Turn", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 1);
      const requestId = newRequestId();

      const stopped = yield* Effect.exit(client.StopTurn({ requestId, sessionId }));
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 2);
      const again = yield* Effect.exit(client.StopTurn({ requestId, sessionId }));
      const whole = yield* untilAllIsRead(client, sessionId, 2);

      assert.isTrue([stopped, again].every(Exit.isSuccess));
      assert.deepStrictEqual(endsOf(whole), ["interrupted", "completed"]);
      assert.deepStrictEqual(fixture.seen.inputs, ["StopTurn", "SendMessage"]);
      assert.strictEqual(
        receiptsIn(dataFolder).find((receipt) => receipt["request_id"] === requestId)?.["turn_id"],
        whole.turns[0]?.id,
      );
    }),
  );

  it.effect("a Stop asked while no Turn runs stops none that starts later either", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const stop = { requestId: newRequestId(), sessionId };

      yield* client.StopTurn(stop);
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 1);
      yield* client.StopTurn(stop);
      const whole = yield* untilAllIsRead(client, sessionId, 1);

      assert.deepStrictEqual(endsOf(whole), ["completed"]);
      assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage"]);
    }),
  );

  for (const [which, stop] of [
    [
      "one Background Task",
      (client: HostClient, requestId: ClientRequestId, sessionId: SessionId) =>
        client.StopBackgroundTask({ requestId, sessionId, itemId: taskId }),
    ],
    [
      "all Background Tasks",
      (client: HostClient, requestId: ClientRequestId, sessionId: SessionId) =>
        client.StopAllBackgroundTasks({ requestId, sessionId }),
    ],
  ] as const) {
    // The second stream was handed no stop of the task, so the Receipt alone holds one back.
    it.effect(`a Stop of ${which} asked again stops none that runs on a later stream`, () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture } = yield* openTestHost();
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        const requestId = newRequestId();

        const first = yield* Effect.exit(stop(client, requestId, sessionId));
        yield* untilSeen(client, () => handed(fixture, "StopTask") === 1);
        yield* Queue.offer(fixture.control, "ends");
        yield* untilClosed(client, sessionId, taskId);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 2);
        yield* untilOpen(client, sessionId, taskId);
        const again = yield* Effect.exit(stop(client, requestId, sessionId));
        yield* untilAllIsRead(client, sessionId, 3);
        const handedAgain = handed(fixture, "StopTask");
        yield* stop(client, newRequestId(), sessionId);
        yield* untilAllIsRead(client, sessionId, 4);

        assert.isTrue([first, again].every(Exit.isSuccess));
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(handedAgain, 1);
        assert.strictEqual(handed(fixture, "StopTask"), 2);
        assert.strictEqual(
          receiptsIn(dataFolder).filter((receipt) => receipt["request_id"] === requestId).length,
          1,
        );
      }),
    );
  }

  it.effect("an answer to a Harness Request is handed over once", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const given = {
        requestId: newRequestId(),
        sessionId,
        itemId: openRequest,
        answer: new Allow({}),
      };

      const answers = yield* twice(() => client.AnswerRequest(given));
      yield* untilClosed(client, sessionId, openRequest);
      const later = yield* Effect.exit(client.AnswerRequest(given));
      yield* untilAllIsRead(client, sessionId, 2);

      assert.isTrue([...answers, later].every(Exit.isSuccess));
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("a change of a Session's settings and a rename do not undo a later one", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const change = {
        requestId: newRequestId(),
        sessionId,
        permissionMode: "askForApproval",
      } as const;
      const rename = { requestId: newRequestId(), sessionId, title: "First" };

      yield* client.ChangeSessionSettings(change);
      yield* client.RenameSession(rename);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
      yield* client.RenameSession({ sessionId, title: "Second" });
      yield* client.ChangeSessionSettings(change);
      yield* client.RenameSession(rename);

      assert.strictEqual(
        (yield* settingsOf(client, sessionId)).settings.permissionMode,
        "fullAccess",
      );
      assert.strictEqual((yield* rowsOf(client))[0]?.title, "Second");
    }),
  );

  it.effect("telling that a Session was seen keeps the time of the first telling", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const seen = { requestId: newRequestId(), sessionId, endedTurn: null };

      yield* TestClock.adjust("1 second");
      yield* client.TellSessionSeen(seen);
      yield* TestClock.adjust("1 second");
      yield* client.TellSessionSeen(seen);
      const first = (yield* rowsOf(client))[0]?.lastSeen ?? null;
      yield* client.TellSessionSeen({ sessionId, endedTurn: null });
      const second = (yield* rowsOf(client))[0]?.lastSeen ?? null;

      assert.strictEqual(first === null ? null : DateTime.toEpochMillis(first), 1000);
      assert.strictEqual(second === null ? null : DateTime.toEpochMillis(second), 2000);
    }),
  );

  it.effect("starting a Session starts one, answered as it started, also once it is deleted", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const start = { requestId: newRequestId(), projectId: project.id };

      const row = yield* client.StartSession(start);
      yield* client.RenameSession({ sessionId: row.id, title: "Renamed" });
      const again = yield* client.StartSession(start);
      const listed = yield* rowsOf(client);
      yield* client.DeleteSession({ sessionId: row.id });
      const afterTheDelete = yield* client.StartSession(start);

      assert.deepStrictEqual([again, afterTheDelete], [row, row]);
      assert.deepStrictEqual(
        listed.map(({ id, title }) => [id, title]),
        [[row.id, "Renamed"]],
      );
      assert.deepStrictEqual(yield* rowsOf(client), []);
    }),
  );

  it.effect("adding a Project and switching its Project Trust are carried out once", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const add = { requestId: newRequestId(), folder: "/Users/someone/code/app" };

      const project = yield* client.ProjectForFolder(add);
      const off = { requestId: newRequestId(), projectId: project.id, projectTrust: false };
      yield* client.ChangeProjectTrust(off);
      const again = yield* client.ProjectForFolder(add);
      yield* client.ChangeProjectTrust({ projectId: project.id, projectTrust: true });
      yield* client.ChangeProjectTrust(off);
      const listed = yield* listOf(client);

      assert.deepStrictEqual(again, project);
      assert.deepStrictEqual(
        listed.map(({ project: told }) => told),
        [project],
      );
    }),
  );

  it.effect("deleting a Session deletes it once, and both requests succeed", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost(warmAdapterFixture("1 second"));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const deletion = { requestId: newRequestId(), sessionId };

      const both = yield* Effect.forkChild(
        Effect.all([client.DeleteSession(deletion), client.DeleteSession(deletion)], {
          concurrency: "unbounded",
        }),
      );
      yield* untilSeen(client, () => fixture.seen.ending === 1);
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(both);
      const later = yield* Effect.exit(client.DeleteSession(deletion));

      assert.isTrue(Exit.isSuccess(later));
      assert.deepStrictEqual(yield* rowsOf(client), []);
    }),
  );
});

describe("an id used before", () => {
  it.effect("refuses a request of any kind with other content, which changes nothing", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      const { id: other } = yield* client.StartSession({ projectId: project.id });
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const requestId = newRequestId();
      yield* client.RenameSession({ requestId, sessionId, title: "Mine" });
      const before = [yield* listOf(client), yield* wholeOf(client, sessionId)];

      const refused = yield* Effect.all([
        Effect.exit(client.RenameSession({ requestId, sessionId, title: "Another" })),
        Effect.exit(client.RenameSession({ requestId, sessionId: other, title: "Mine" })),
        Effect.exit(client.StopTurn({ requestId, sessionId })),
        Effect.exit(client.StopBackgroundTask({ requestId, sessionId, itemId: taskId })),
        Effect.exit(client.StopAllBackgroundTasks({ requestId, sessionId })),
        Effect.exit(
          client.AnswerRequest({
            requestId,
            sessionId,
            itemId: openRequest,
            answer: new Allow({}),
          }),
        ),
        Effect.exit(
          client.ChangeSessionSettings({ requestId, sessionId, permissionMode: "askForApproval" }),
        ),
        Effect.exit(client.TellSessionSeen({ requestId, sessionId: other, endedTurn: null })),
        Effect.exit(client.DeleteSession({ requestId, sessionId: other })),
        Effect.exit(client.StartSession({ requestId, projectId: project.id })),
        Effect.exit(client.ProjectForFolder({ requestId, folder: "/Users/someone/code/new" })),
        Effect.exit(
          client.ChangeProjectTrust({ requestId, projectId: project.id, projectTrust: false }),
        ),
      ]);
      const message = yield* Effect.exit(
        client.SendMessage({
          sessionId: other,
          itemId: SessionItemId.make(requestId),
          text: "Hello.",
        }),
      );
      const after = [yield* listOf(client), yield* wholeOf(client, sessionId)];

      assert.deepStrictEqual(
        refused.map(refusalOf),
        refused.map(() => "RequestIdUsed"),
      );
      assert.strictEqual(refusalOf(message), "itemIdTaken");
      yield* client.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) });
      yield* untilClosed(client, sessionId, openRequest);

      assert.deepStrictEqual(after, before);
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest"]);
      assert.strictEqual(
        (yield* settingsOf(client, sessionId)).settings.permissionMode,
        "fullAccess",
      );
    }),
  );

  it.effect("refuses a message with other words, another Session or other images", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const other = yield* newSession(client);
      const itemId = yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);

      const refused = yield* Effect.all([
        Effect.exit(client.SendMessage({ sessionId, itemId, text: "Goodbye." })),
        Effect.exit(client.SendMessage({ sessionId: other, itemId, text: "Hello." })),
        Effect.exit(
          client.SendMessage({ sessionId, itemId, text: "Hello.", images: [randomUUID()] }),
        ),
      ]);
      const same = yield* Effect.exit(
        client.SendMessage({ sessionId, itemId, text: "Hello.", images: [] }),
      );

      assert.deepStrictEqual(refused.map(refusalOf), ["itemIdTaken", "itemIdTaken", "itemIdTaken"]);
      assert.isTrue(Exit.isSuccess(same));
      assert.deepStrictEqual(messagesOf(yield* wholeOf(client, sessionId)), ["Hello."]);
      assert.deepStrictEqual(messagesOf(yield* wholeOf(client, other)), []);
    }),
  );
});

describe("a refusal", () => {
  it.effect("the user cannot lift is given again, with no new check of the request", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const change = { requestId: newRequestId(), sessionId, picks: { model: "big" } };

      const undeclared = yield* Effect.exit(client.ChangeSessionSettings(change));
      yield* untilDeclared(client, sessionId);
      const again = yield* Effect.exit(client.ChangeSessionSettings(change));
      const underItsOwnId = yield* Effect.exit(
        client.ChangeSessionSettings({ sessionId, picks: { model: "big" } }),
      );

      assert.strictEqual(refusalOf(undeclared), "notDeclared");
      assert.deepStrictEqual(again, undeclared);
      assert.isTrue(Exit.isSuccess(underItsOwnId));
    }),
  );

  it.effect("of a message, a rename, a folder and a Project is given again as it was", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const requestIds = [newRequestId(), newRequestId(), newRequestId()] as const;
      const itemId = newMessageId();
      const image = randomUUID();
      const asks = [
        () => client.SendMessage({ sessionId, itemId, text: "Look.", images: [image] }),
        () => client.RenameSession({ requestId: requestIds[0], sessionId, title: " " }),
        () => client.ProjectForFolder({ requestId: requestIds[1], folder: "code/app" }),
        () =>
          client.StartSession({ requestId: requestIds[2], projectId: ProjectId.make("no-such") }),
      ];

      const answers = yield* Effect.forEach(asks, (ask) => twice<unknown, { _tag: string }>(ask));

      assert.deepStrictEqual(
        answers.map(([first]) => refusalOf(first)),
        ["imageNotFound", "titleEmpty", "FolderRefused", "ProjectNotFound"],
      );
      for (const [first, second] of answers) {
        assert.deepStrictEqual(second, first);
      }
    }),
  );

  it.effect("for an open Harness Request is lifted by its answer", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };

      const refused = yield* Effect.exit(client.SendMessage(message));
      yield* client.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) });
      yield* untilClosed(client, sessionId, openRequest);
      const taken = yield* Effect.exit(client.SendMessage(message));

      assert.strictEqual(refusalOf(refused), "requestOpen");
      assert.isTrue(Exit.isSuccess(taken));
      assert.include(messagesOf(yield* wholeOf(client, sessionId)), "Hello.");
    }),
  );

  it.effect("for a running Turn, or one being stopped, is lifted by its end", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 1);
      const command = { sessionId, itemId: newMessageId(), text: "/compact" };
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };

      const whileRunning = yield* Effect.exit(client.SendMessage(command));
      fixture.holdTheStop();
      yield* client.StopTurn({ sessionId });
      const whileStopping = yield* Effect.exit(client.SendMessage(message));
      yield* Queue.offer(fixture.control, "stopEnds");
      yield* untilEnded(client, sessionId, 1);
      const commandTaken = yield* Effect.exit(client.SendMessage(command));
      yield* untilEnded(client, sessionId, 2);
      const messageTaken = yield* Effect.exit(client.SendMessage(message));
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.strictEqual(refusalOf(whileRunning), "slashCommandWhileTurnRuns");
      assert.strictEqual(refusalOf(whileStopping), "turnRunning");
      assert.isTrue([commandTaken, messageTaken].every(Exit.isSuccess));
      assert.deepStrictEqual(messagesOf(whole), [worksOn, "/compact", "Hello."]);
    }),
  );

  it.effect("for a Permission Mode other than the running Turn's is lifted by picking it", () =>
    Effect.gen(function* () {
      const { client } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 1);
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };

      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      const refused = yield* Effect.exit(client.SendMessage(message));
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
      const taken = yield* Effect.exit(client.SendMessage(message));

      assert.strictEqual(refusalOf(refused), "permissionModeChanged");
      assert.isTrue(Exit.isSuccess(taken));
      assert.deepStrictEqual(messagesOf(yield* wholeOf(client, sessionId)), [worksOn, "Hello."]);
    }),
  );

  it.effect("for a Background Task the message would end is lifted by the task's end", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost(
        warmAdapterFixture(0, () => Effect.succeed(false)),
      );
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, startsATask);
      yield* untilEnded(client, sessionId, 1);
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };

      const refused = yield* Effect.exit(client.SendMessage(message));
      yield* Queue.offer(fixture.control, "asks");
      yield* untilOpen(client, sessionId, openRequest);
      yield* client.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) });
      yield* untilClosed(client, sessionId, taskId);
      const taken = yield* Effect.exit(client.SendMessage(message));

      assert.strictEqual(refusalOf(refused), "backgroundTasksRunning");
      assert.isTrue(Exit.isSuccess(taken));
      assert.strictEqual((yield* untilEnded(client, sessionId, 2)).turns.length, 2);
    }),
  );

  // No Receipt can be kept of a Session the Host does not have, as a Session's go with it, nor under
  // an id that is none.
  it.effect("for a Session the Host does not have, or a message's malformed id, keeps none", () =>
    Effect.gen(function* () {
      const { client, dataFolder } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const none = SessionId.make(randomUUID());
      const requestId = newRequestId();
      const before = receiptsIn(dataFolder);

      const renamed = yield* Effect.exit(
        client.RenameSession({ requestId, sessionId: none, title: "Mine" }),
      );
      const stopped = yield* Effect.all([
        Effect.exit(client.StopTurn({ requestId, sessionId: none })),
        Effect.exit(client.StopAllBackgroundTasks({ requestId, sessionId: none })),
      ]);
      const sent = yield* Effect.exit(
        client.SendMessage({ sessionId, itemId: SessionItemId.make("message-1"), text: "Hello." }),
      );
      const after = receiptsIn(dataFolder);
      const ofASession = yield* Effect.exit(
        client.RenameSession({ requestId, sessionId, title: "Mine" }),
      );

      assert.strictEqual(refusalOf(renamed), "sessionNotFound");
      assert.isTrue(stopped.every(Exit.isSuccess));
      assert.strictEqual(refusalOf(sent), "itemIdInvalid");
      assert.deepStrictEqual(after, before);
      assert.isTrue(Exit.isSuccess(ofASession));
    }),
  );
});

describe("answers to one Harness Request", () => {
  it.effect("equal ones under two ids both succeed, and one is handed over", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const allow = { sessionId, itemId: openRequest, answer: new Allow({}) };

      const together = yield* Effect.all(
        [Effect.exit(client.AnswerRequest(allow)), Effect.exit(client.AnswerRequest(allow))],
        { concurrency: "unbounded" },
      );
      yield* untilClosed(client, sessionId, openRequest);
      const later = yield* Effect.exit(client.AnswerRequest(allow));
      const differing = yield* Effect.exit(
        client.AnswerRequest({ ...allow, answer: new Deny({ words: null }) }),
      );
      yield* untilAllIsRead(client, sessionId, 2);

      assert.isTrue([...together, later].every(Exit.isSuccess));
      assert.strictEqual(refusalOf(differing), "requestNotOpen");
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("ones that differ and arrive together: one is taken, the other refused", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);

      const answers = yield* Effect.forEach(
        [new Allow({}), new Deny({ words: "No." })],
        (answer) => Effect.exit(client.AnswerRequest({ sessionId, itemId: openRequest, answer })),
        { concurrency: "unbounded" },
      );
      yield* untilClosed(client, sessionId, openRequest);
      yield* untilAllIsRead(client, sessionId, 2);

      assert.strictEqual(answers.filter(Exit.isSuccess).length, 1);
      assert.include(answers.map(refusalOf), "requestNotOpen");
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("ones with the same choice are equal only with the same words", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, presentsAPlan);
      yield* untilOpen(client, sessionId, planRequestId);
      const keepPlanning = (words: string | null) =>
        Effect.exit(
          client.AnswerRequest({
            sessionId,
            itemId: planRequestId,
            answer: new KeepPlanning({ words }),
          }),
        );

      const first = yield* keepPlanning("Shorter.");
      const equal = yield* keepPlanning("Shorter.");
      const otherWords = yield* keepPlanning("Longer.");
      const noWords = yield* keepPlanning(null);
      const approved = yield* Effect.exit(
        client.AnswerRequest({ sessionId, itemId: planRequestId, answer: new Approve({}) }),
      );
      yield* untilClosed(client, sessionId, planRequestId);
      yield* untilAllIsRead(client, sessionId, 1);

      assert.isTrue([first, equal].every(Exit.isSuccess));
      assert.deepStrictEqual([otherWords, noWords, approved].map(refusalOf), [
        "requestNotOpen",
        "requestNotOpen",
        "requestNotOpen",
      ]);
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("with no words and with blank ones are equal under two ids, and differ under one", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const requestId = newRequestId();
      const deny = (words: string | null, id = newRequestId()) =>
        Effect.exit(
          client.AnswerRequest({
            requestId: id,
            sessionId,
            itemId: openRequest,
            answer: new Deny({ words }),
          }),
        );

      const first = yield* deny(null, requestId);
      const blank = yield* deny(" ");
      const blankUnderOneId = yield* deny(" ", requestId);
      yield* untilClosed(client, sessionId, openRequest);
      const blankLater = yield* deny(" ");
      yield* untilAllIsRead(client, sessionId, 2);

      assert.isTrue([first, blank, blankLater].every(Exit.isSuccess));
      assert.strictEqual(refusalOf(blankUnderOneId), "RequestIdUsed");
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("one the Session Record never held counts only until its request is closed", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      fixture.takeAnswersClosingNothing();
      const allow = { sessionId, itemId: openRequest, answer: new Allow({}) };
      const first = { ...allow, requestId: newRequestId() };

      yield* client.AnswerRequest(first);
      const whileOpen = yield* Effect.exit(client.AnswerRequest(allow));
      yield* Queue.offer(fixture.control, "closesTheTask");
      const closed = yield* untilClosed(client, sessionId, openRequest);
      const onceClosed = yield* Effect.exit(client.AnswerRequest(allow));
      const replayed = yield* Effect.exit(client.AnswerRequest(first));
      yield* untilAllIsRead(client, sessionId, 2);

      assert.strictEqual(closed.items.find(({ id }) => id === openRequest)?.closing, "interrupted");
      assert.isTrue([whileOpen, replayed].every(Exit.isSuccess));
      assert.strictEqual(refusalOf(onceClosed), "requestNotOpen");
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("an equal approval later leaves the Turn the mode the Harness took", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, presentsAPlan);
      yield* untilOpen(client, sessionId, planRequestId);
      const approve = { sessionId, itemId: planRequestId, answer: new Approve({}) };
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      yield* client.AnswerRequest(approve);
      yield* untilClosed(client, sessionId, planRequestId);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
      refuseATurnWithNoMode(dataFolder);
      const requestId = newRequestId();

      const equal = yield* Effect.exit(client.AnswerRequest({ ...approve, requestId }));
      const whole = yield* wholeOf(client, sessionId);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      yield* untilAllIsRead(client, sessionId, 1);

      assert.isTrue(Exit.isSuccess(equal));
      assert.isTrue(receiptsIn(dataFolder).some((receipt) => receipt["request_id"] === requestId));
      assert.strictEqual(whole.turns[0]?.permissionMode, "askForApproval");
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );

  it.effect("are compared with the one the Session Record holds, also with no Receipt of it", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      yield* client.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) });
      yield* untilClosed(client, sessionId, openRequest);
      yield* stopHost;
      // As a DM Bench without Receipts left it.
      inDatabase(dataFolder, (db) =>
        db.exec("DROP TABLE receipts; DELETE FROM dm_bench_migrations WHERE id = 21"),
      );

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      const before = receiptsIn(dataFolder);
      const equal = yield* Effect.exit(
        again.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) }),
      );
      const differing = yield* Effect.exit(
        again.AnswerRequest({ sessionId, itemId: openRequest, answer: new Deny({ words: null }) }),
      );

      assert.deepStrictEqual(before, []);
      assert.isTrue(Exit.isSuccess(equal));
      assert.strictEqual(refusalOf(differing), "requestNotOpen");
      assert.strictEqual(next.seen.opened, 0);
    }),
  );
});

describe("a request as it is written on its connection", () => {
  it.effect("went out when that closes right after it, and not when it was closing before", () =>
    Effect.gen(function* () {
      const { client: watching, host } = yield* openTestHost();
      const sessionId = yield* newSession(watching);
      closeAfter("SendMessage", 1);
      const closesAfter = yield* connect(host);
      yield* closesAfter.DescribeHost();
      vi.unstubAllGlobals();
      const { newest } = notingFrames();
      const closing = yield* connect(host);
      yield* closing.DescribeHost();
      const wentOut: Array<string> = [];
      const sendOn = (client: HostClient, text: string) =>
        client.SendMessage({ sessionId, itemId: newMessageId(), text }).pipe(
          Effect.provideService(Asker, {
            callsBack: false,
            wentOut: () => void wentOut.push(text),
          }),
          Effect.exit,
          TestClock.withLive,
        );

      const cutAfter = yield* sendOn(closesAfter, worksOn);
      yield* untilTurns(watching, sessionId, 1);
      newest().close();
      const cutBefore = yield* sendOn(closing, "Never on its way.");

      assert.isTrue([cutAfter, cutBefore].every(Exit.isFailure));
      assert.deepStrictEqual(wentOut, [worksOn]);
      assert.deepStrictEqual(messagesOf(yield* wholeOf(watching, sessionId)), [worksOn]);
    }),
  );

  for (const [ends, over, expected] of [
    [
      "its 30 s are over",
      (_: Fiber.Fiber<unknown, unknown>) => TestClock.adjust("30 seconds"),
      "Unanswered",
    ],
    [
      "its asker has gone",
      (asking: Fiber.Fiber<unknown, unknown>) => Fiber.interrupt(asking),
      undefined,
    ],
  ] as const) {
    it.effect(`is let go here once ${ends}, and not called back from the Host`, () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const {
          client: watching,
          fixture,
          host,
        } = yield* openTestHost(warmAdapterFixture(0, () => Queue.take(answers)));
        const sessionId = yield* newSession(watching);
        yield* send(watching, sessionId, "Hello.");
        yield* untilEnded(watching, sessionId, 1);
        const { frames } = notingFrames("SendMessage");
        const { client, connectionOpen } = yield* TestClock.withLive(
          linkToHost({ url: host.url, access }),
        );
        const waiting = { here: 0 };
        const message = { sessionId, itemId: newMessageId(), text: "Hello again." };
        const asking = yield* Effect.forkChild(
          askAgainOnceBack({
            ask: Effect.suspend(() => {
              waiting.here += 1;
              return client.SendMessage(message);
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  waiting.here -= 1;
                }),
              ),
            ),
            connectionOpen,
          }),
          { startImmediately: true },
        );
        yield* untilSeen(watching, () => fixture.seen.asked.length === 1);
        const before = waiting.here;

        yield* over(asking);
        const outcome = refusalOf(yield* Fiber.await(asking));
        yield* wholeOf(client, sessionId);
        yield* Queue.offer(answers, true);
        const whole = yield* untilEnded(watching, sessionId, 2);

        assert.strictEqual(outcome, expected);
        assert.deepStrictEqual([before, waiting.here], [1, 0]);
        assert.deepStrictEqual(calledBackOf(frames, "SendMessage"), { sent: 1, calledBack: 0 });
        assert.deepStrictEqual(calledBackOf(frames, "OpenSession"), { sent: 1, calledBack: 1 });
        assert.deepStrictEqual(messagesOf(whole), ["Hello.", "Hello again."]);
      }),
    );
  }
});

/** A Client on a connection of its own, which `leave` closes with all it still waits for. */
const clientThatLeaves = Effect.fnUntraced(function* (host: RunningHost) {
  const connection = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(connection, Exit.void));
  const client = yield* connect(host).pipe(Scope.provide(connection));
  return { client, leave: Scope.close(connection, Exit.void) };
});

/** Renames under the id until the Host no longer refuses it as another request's. */
const untilFree = Effect.fnUntraced(function* (
  client: HostClient,
  rename: { readonly requestId: ClientRequestId; sessionId: SessionId; title: string },
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const renamed = yield* Effect.exit(client.RenameSession(rename));
    if (refusalOf(renamed) !== "RequestIdUsed") {
      return assert.isTrue(Exit.isSuccess(renamed));
    }
  }
  return assert.fail("The id did not become free.");
});

describe("a Session whose delete is under way", () => {
  it.effect("keeps no refusal the delete alone caused, so a Host that ends first takes it", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture("1 hour");
      const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, openRequest);
      const asked = { sessionId, itemId: openRequest, answer: new Allow({}) };
      const requestIds = [newRequestId(), newRequestId(), newRequestId(), newRequestId()] as const;
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };
      const asks = (of: HostClient) => [
        () => of.RenameSession({ requestId: requestIds[0], sessionId, title: "Mine" }),
        () => of.TellSessionSeen({ requestId: requestIds[1], sessionId, endedTurn: null }),
        () =>
          of.ChangeSessionSettings({
            requestId: requestIds[2],
            sessionId,
            permissionMode: "askForApproval",
          }),
        () => of.AnswerRequest({ requestId: requestIds[3], ...asked }),
        () => of.SendMessage(message),
      ];
      const askAll = (of: HostClient) =>
        Effect.forEach(asks(of), (ask) => Effect.exit<void, { _tag: string }, never>(ask()));

      yield* Effect.forkChild(Effect.exit(client.DeleteSession({ sessionId })));
      yield* untilSeen(client, () => fixture.seen.ending === 1);
      const whileDeleting = yield* askAll(client);
      const kept = receiptsIn(dataFolder).map((receipt) => receipt["request_id"]);
      yield* stopHost;
      const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const checkedAgain = yield* askAll(again);

      assert.deepStrictEqual(whileDeleting.map(refusalOf), [
        "sessionNotFound",
        "SessionNotFound",
        "sessionNotFound",
        "sessionNotFound",
        "sessionNotFound",
      ]);
      for (const id of [...requestIds, ClientRequestId.make(message.itemId)]) {
        assert.notInclude(kept, id);
      }
      // The Host's end closed the Harness Request, so its answer is refused for that now.
      assert.deepStrictEqual(checkedAgain.map(refusalOf), [
        undefined,
        undefined,
        undefined,
        "requestNotOpen",
        undefined,
      ]);
    }),
  );

  for (const [which, stop] of [
    [
      "one Background Task",
      (client: HostClient, sessionId: SessionId) =>
        client.StopBackgroundTask({ sessionId, itemId: taskId }),
    ],
    [
      "all Background Tasks",
      (client: HostClient, sessionId: SessionId) => client.StopAllBackgroundTasks({ sessionId }),
    ],
  ] as const) {
    it.effect(`hands its stream no Stop of ${which}`, () =>
      Effect.gen(function* () {
        const { client, fixture } = yield* openTestHost();
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        const other = yield* newSession(client);
        const opensTheOthers = yield* send(client, other, startsATask);
        yield* untilEnded(client, other, 1);
        fixture.holdTheStop();

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilSeen(client, () => handed(fixture, "StopTurn") === 1);
        const stopped = yield* Effect.exit(stop(client, sessionId));
        // A Stop handed later on another Session's stream, and read there: it shows that Stops are
        // handed and noted meanwhile, not that the first stream's own inputs are all read.
        yield* stop(client, other);
        yield* untilSeen(client, () =>
          fixture.seen.openingMessageAtEachTaskStop.includes(opensTheOthers),
        );
        const taskStopsOn = [...fixture.seen.openingMessageAtEachTaskStop];
        const meanwhile = yield* untilOpen(client, sessionId, taskId);
        yield* Queue.offer(fixture.control, "stopEnds");
        yield* Fiber.join(deleting);

        assert.isTrue(Exit.isSuccess(stopped));
        assert.deepStrictEqual(endsOf(meanwhile), ["completed", null]);
        assert.deepStrictEqual(taskStopsOn, [opensTheOthers]);
        assert.deepStrictEqual(fixture.seen.inputs, [
          `StartTurn ${worksOn}`,
          "StopTurn",
          "StopTask",
        ]);
        assert.deepStrictEqual(
          (yield* rowsOf(client)).map(({ id }) => id),
          [other],
        );
      }),
    );
  }
});

describe("an id under which a request is still being carried out", () => {
  it.effect("is a waiting message's own, while the Session's other requests go ahead", () =>
    Effect.gen(function* () {
      const answers = yield* Queue.unbounded<boolean>();
      const { client, fixture } = yield* openTestHost(
        warmAdapterFixture(0, () => Queue.take(answers)),
      );
      const sessionId = yield* newSession(client);
      const other = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const itemId = newMessageId();
      const requestId = ClientRequestId.make(itemId);
      const settings = { sessionId, permissionMode: "askForApproval" } as const;

      const sending = yield* Effect.forkChild(
        client.SendMessage({ sessionId, itemId, text: "Hello again." }),
      );
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      const underItsId = yield* Effect.all([
        Effect.exit(client.ChangeSessionSettings({ requestId, ...settings })),
        Effect.exit(client.RenameSession({ requestId, sessionId, title: "Mine" })),
        Effect.exit(client.DeleteSession({ requestId, sessionId })),
        Effect.exit(client.DeleteSession({ requestId, sessionId: other })),
        Effect.exit(client.ProjectForFolder({ requestId, folder: "/Users/someone/code/new" })),
      ]);
      const otherWords = yield* Effect.exit(
        client.SendMessage({ sessionId, itemId, text: "Goodbye." }),
      );
      const underAnother = yield* Effect.exit(client.ChangeSessionSettings(settings));
      yield* Queue.offerAll(answers, [true, true]);
      yield* Fiber.join(sending);
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(
        underItsId.map(refusalOf),
        underItsId.map(() => "RequestIdUsed"),
      );
      assert.strictEqual(refusalOf(otherWords), "itemIdTaken");
      assert.isTrue(Exit.isSuccess(underAnother));
      assert.deepStrictEqual(messagesOf(whole), ["Hello.", "Hello again."]);
      assert.strictEqual(whole.turns[1]?.permissionMode, "askForApproval");
      assert.deepStrictEqual(
        new Set((yield* rowsOf(client)).map(({ title }) => title)),
        new Set(["Hello.", null]),
      );
    }),
  );

  it.effect("is a delete's own until the Session is removed, whatever else asks under it", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost(warmAdapterFixture("1 second"));
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      const { id: other } = yield* client.StartSession({ projectId: project.id });
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const requestId = newRequestId();
      const ofTheOther = (yield* rowsOf(client)).filter(({ id }) => id === other);

      const deleting = yield* Effect.forkChild(client.DeleteSession({ requestId, sessionId }));
      yield* untilSeen(client, () => fixture.seen.ending === 1);
      const refused = yield* Effect.all([
        Effect.exit(client.DeleteSession({ requestId, sessionId: other })),
        Effect.exit(client.RenameSession({ requestId, sessionId: other, title: "Mine" })),
        Effect.exit(client.StopTurn({ requestId, sessionId: other })),
        Effect.exit(client.StartSession({ requestId, projectId: project.id })),
        Effect.exit(client.ProjectForFolder({ requestId, folder: "/Users/someone/code/new" })),
      ]);
      const message = yield* Effect.exit(
        client.SendMessage({
          sessionId: other,
          itemId: SessionItemId.make(requestId),
          text: "Hello.",
        }),
      );
      const whileDeleting = (yield* rowsOf(client)).length;
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(deleting);
      const listed = yield* listOf(client);

      assert.deepStrictEqual(
        refused.map(refusalOf),
        refused.map(() => "RequestIdUsed"),
      );
      assert.strictEqual(refusalOf(message), "itemIdTaken");
      assert.strictEqual(whileDeleting, 2);
      assert.deepStrictEqual(
        listed.map(({ sessions }) => sessions),
        [ofTheOther],
      );
    }),
  );

  it.effect(
    "a Session being deleted takes no change, and another delete of it joins the first",
    () =>
      Effect.gen(function* () {
        const { client, fixture } = yield* openTestHost(warmAdapterFixture("1 second"));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInTheBackground);
        yield* untilOpen(client, sessionId, openRequest);
        const other = yield* newSession(client);
        const before = yield* rowsOf(client);

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilSeen(client, () => fixture.seen.ending === 1);
        const refused = yield* Effect.all([
          Effect.exit(client.RenameSession({ sessionId, title: "Another" })),
          Effect.exit(client.TellSessionSeen({ sessionId, endedTurn: null })),
          Effect.exit(
            client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" }),
          ),
          Effect.exit(
            client.AnswerRequest({ sessionId, itemId: openRequest, answer: new Allow({}) }),
          ),
          Effect.exit(client.SendMessage({ sessionId, itemId: newMessageId(), text: "Hello." })),
        ]);
        const stopped = yield* Effect.exit(client.StopTurn({ sessionId }));
        const meanwhile = yield* rowsOf(client);
        const joinsUnder = newRequestId();
        const joining = yield* onItsWay(
          client,
          client.DeleteSession({ requestId: joinsUnder, sessionId }),
        );
        // Its id is held only once it has joined.
        const underItsId = yield* Effect.exit(
          client.RenameSession({ requestId: joinsUnder, sessionId: other, title: "Mine" }),
        );
        const joiningThen = joining.pollUnsafe();
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(deleting);
        const joined = yield* Fiber.join(joining);

        assert.deepStrictEqual(refused.map(refusalOf), [
          "sessionNotFound",
          "SessionNotFound",
          "sessionNotFound",
          "sessionNotFound",
          "sessionNotFound",
        ]);
        assert.isTrue(Exit.isSuccess(stopped));
        assert.deepStrictEqual(
          meanwhile.map(({ lastSeen, title }) => [lastSeen, title]),
          before.map(({ lastSeen, title }) => [lastSeen, title]),
        );
        assert.strictEqual(refusalOf(underItsId), "RequestIdUsed");
        assert.isUndefined(joiningThen);
        assert.isTrue(Exit.isSuccess(joined));
        assert.deepStrictEqual(
          (yield* rowsOf(client)).map(({ id }) => id),
          [other],
        );
      }),
  );

  it.effect("a waiting message's is free again once its Client has gone", () =>
    Effect.gen(function* () {
      const { client, fixture, host } = yield* openTestHost(
        warmAdapterFixture(0, () => Effect.never),
      );
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const itemId = newMessageId();
      const rename = { requestId: ClientRequestId.make(itemId), sessionId, title: "Mine" };
      const leaving = yield* clientThatLeaves(host);

      yield* Effect.forkChild(
        Effect.exit(leaving.client.SendMessage({ sessionId, itemId, text: "Hello again." })),
      );
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      const whileItWaits = yield* Effect.exit(client.RenameSession(rename));
      yield* leaving.leave;
      yield* untilFree(client, rename);

      assert.strictEqual(refusalOf(whileItWaits), "RequestIdUsed");
      assert.deepStrictEqual(
        (yield* rowsOf(client)).map(({ title }) => title),
        ["Mine"],
      );
      assert.deepStrictEqual(messagesOf(yield* wholeOf(client, sessionId)), ["Hello."]);
    }),
  );

  it.effect("a delete's stays its own once its Client has gone, until the Session is removed", () =>
    Effect.gen(function* () {
      const { client, fixture, host } = yield* openTestHost(
        warmAdapterFixture("1 second", () => Effect.never),
      );
      const sessionId = yield* newSession(client);
      const other = yield* newSession(client);
      for (const each of [sessionId, other]) {
        yield* send(client, each, "Hello.");
        yield* untilEnded(client, each, 1);
      }
      const requestId = newRequestId();
      const itemId = newMessageId();
      const underTheDeletes = { requestId, sessionId: other, title: "Under the delete's" };
      const leaving = yield* clientThatLeaves(host);

      yield* Effect.forkChild(Effect.exit(leaving.client.DeleteSession({ requestId, sessionId })));
      yield* untilSeen(client, () => fixture.seen.ending === 1);
      yield* Effect.forkChild(
        Effect.exit(leaving.client.SendMessage({ sessionId: other, itemId, text: "Hello again." })),
      );
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      yield* leaving.leave;
      // The Host has let go of what that Client asked once its waiting message's id is free.
      yield* untilFree(client, {
        requestId: ClientRequestId.make(itemId),
        sessionId: other,
        title: "Under the message's",
      });
      const whileRemoving = yield* Effect.exit(client.RenameSession(underTheDeletes));
      const rowsThen = (yield* rowsOf(client)).length;
      yield* TestClock.adjust("2 seconds");
      yield* untilFree(client, underTheDeletes);

      assert.strictEqual(refusalOf(whileRemoving), "RequestIdUsed");
      assert.strictEqual(rowsThen, 2);
      assert.deepStrictEqual(
        (yield* rowsOf(client)).map(({ title }) => title),
        ["Under the delete's"],
      );
    }),
  );
});

describe("a Host killed", { timeout: 30_000 }, () => {
  it.effect("right after it answered answers the same requests from their Receipts", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder);
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const start = { requestId: newRequestId(), projectId: project.id };
      const row = yield* client.StartSession(start);
      const sessionId = row.id;
      const rename = { requestId: newRequestId(), sessionId, title: "First" };
      yield* client.RenameSession(rename);
      yield* client.RenameSession({ sessionId, title: "Second" });
      const pick = { requestId: newRequestId(), sessionId, picks: { model: "big" } };
      const undeclared = yield* Effect.exit(client.ChangeSessionSettings(pick));
      const message = { sessionId, itemId: newMessageId(), text: worksOn };
      yield* client.SendMessage(message);
      const signal = yield* kill;

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      yield* untilDeclared(again, sessionId);
      const answers = [
        yield* Effect.exit(again.SendMessage(message)),
        yield* Effect.exit(again.StartSession(start)),
        yield* Effect.exit(again.RenameSession(rename)),
        yield* Effect.exit(again.ChangeSessionSettings(pick)),
      ];
      const underItsOwnId = yield* Effect.exit(
        again.ChangeSessionSettings({ sessionId, picks: { model: "big" } }),
      );
      const whole = yield* untilAllIsRead(again, sessionId, 2);

      assert.strictEqual(signal, "SIGKILL");
      assert.strictEqual(refusalOf(undeclared), "notDeclared");
      assert.deepStrictEqual(answers, [Exit.void, Exit.succeed(row), Exit.void, undeclared]);
      assert.isTrue(Exit.isSuccess(underItsOwnId));
      assert.deepStrictEqual(messagesOf(whole), [worksOn, "The last one."]);
      // The killed Host ran on the real clock, so its Turn's start is the later one.
      assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped"]);
      assert.deepStrictEqual(
        next.starts.map((started) => started.message.text),
        ["The last one."],
      );
      assert.deepStrictEqual(
        (yield* rowsOf(again)).map(({ title }) => title),
        ["Second"],
      );
    }),
  );

  it.effect("before it saved a request has no Receipt of it and no change, and takes it then", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill, untilStreamAsked } = yield* killableHost(dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const message = { sessionId, itemId: newMessageId(), text: "Hello again." };
      const sending = yield* Effect.forkChild(Effect.exit(client.SendMessage(message)));
      yield* untilStreamAsked;
      const signal = yield* kill;
      const unanswered = yield* Fiber.join(sending);

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      const before = yield* wholeOf(again, sessionId);
      const receipts = receiptsIn(dataFolder).map((receipt) => receipt["request_id"]);
      yield* again.SendMessage(message);
      const whole = yield* untilEnded(again, sessionId, 2);

      assert.strictEqual(signal, "SIGKILL");
      assert.isTrue(Exit.isFailure(unanswered));
      assert.deepStrictEqual(messagesOf(before), ["Hello."]);
      assert.notInclude(receipts, message.itemId);
      assert.deepStrictEqual(messagesOf(whole), ["Hello.", "Hello again."]);
      assert.strictEqual(next.starts.length, 1);
    }),
  );
});

describe("a Receipt and the change of its request", () => {
  it.effect("are saved together or not at all, and nothing is told or handed over without", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, host } = yield* openTestHost();
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      yield* send(client, sessionId, worksOn);
      yield* untilTurns(client, sessionId, 1);
      const { id: asking } = yield* client.StartSession({ projectId: project.id });
      yield* send(client, asking, asksInTheBackground);
      yield* untilOpen(client, asking, openRequest);
      const answer = { sessionId: asking, itemId: openRequest, answer: new Allow({}) };
      const state = Effect.gen(function* () {
        const whole = yield* wholeOf(client, sessionId);
        return {
          list: yield* listOf(client),
          messages: messagesOf(whole),
          ends: whole.turns.map(({ end }) => end),
          settings: (yield* settingsOf(client, sessionId)).settings,
        };
      });
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };
      const told = yield* Queue.unbounded<ListUpdate>();
      // On a connection of its own: a request that fails as these do ends the others on its own.
      yield* (yield* connect(host)).OpenList().pipe(
        Stream.runForEach((update) => Queue.offer(told, update)),
        Effect.forkScoped,
      );
      const first = yield* Queue.take(told);
      const before = yield* state;
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER no_receipts BEFORE INSERT ON receipts
                 BEGIN SELECT RAISE(ABORT, 'No Receipt is saved.'); END`),
      );

      const failed = yield* Effect.all([
        Effect.exit(client.SendMessage(message)),
        Effect.exit(client.StopTurn({ sessionId })),
        Effect.exit(client.AnswerRequest(answer)),
        Effect.exit(client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" })),
        Effect.exit(client.RenameSession({ sessionId, title: "Another" })),
        Effect.exit(client.TellSessionSeen({ sessionId, endedTurn: null })),
        Effect.exit(client.StartSession({ projectId: project.id })),
        Effect.exit(client.ProjectForFolder({ folder: "/Users/someone/code/new" })),
        Effect.exit(client.ChangeProjectTrust({ projectId: project.id, projectTrust: false })),
      ]);
      const after = yield* state;
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_receipts"));
      yield* client.ProjectForFolder({ folder: "/Users/someone/code/next" });
      const toldFirst = yield* Queue.take(told);
      const taken = [
        yield* Effect.exit(client.SendMessage(message)),
        yield* Effect.exit(client.AnswerRequest(answer)),
      ];
      const whole = yield* untilEnded(client, sessionId, 1);
      yield* untilClosed(client, asking, openRequest);
      yield* untilAllIsRead(client, asking, 2);

      assert.strictEqual(first._tag, "WholeList");
      assert.deepStrictEqual(
        failed.map(({ _tag }) => _tag),
        failed.map(() => "Failure"),
      );
      assert.deepStrictEqual(after, before);
      assert.strictEqual(
        toldFirst._tag === "ProjectAdded" ? toldFirst.project.folder : toldFirst._tag,
        "/Users/someone/code/next",
      );
      assert.deepStrictEqual(fixture.seen.inputs.toSorted(), [
        "AnswerRequest",
        "SendMessage",
        "StartTurn The last one.",
      ]);
      assert.deepStrictEqual(endsOf(whole), ["completed"]);
      assert.deepStrictEqual(
        taken.map(({ _tag }) => _tag),
        ["Success", "Success"],
      );
    }),
  );

  it.effect("an approved plan's go with its Turn's Permission Mode, or neither is saved", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, presentsAPlan);
      yield* untilOpen(client, sessionId, planRequestId);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      const approve = {
        requestId: newRequestId(),
        sessionId,
        itemId: planRequestId,
        answer: new Approve({}),
      };
      const isKept = () =>
        receiptsIn(dataFolder).some((receipt) => receipt["request_id"] === approve.requestId);
      refuseATurnWithNoMode(dataFolder);

      const failed = yield* Effect.exit(client.AnswerRequest(approve));
      const keptOfTheFailed = isKept();
      const between = yield* wholeOf(client, sessionId);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_mode"));
      const taken = yield* Effect.exit(client.AnswerRequest(approve));
      yield* untilClosed(client, sessionId, planRequestId);
      const whole = yield* untilAllIsRead(client, sessionId, 1);

      assert.isTrue(Exit.isFailure(failed));
      assert.isFalse(keptOfTheFailed);
      assert.strictEqual(between.turns[0]?.permissionMode, "fullAccess");
      assert.isTrue(Exit.isSuccess(taken));
      assert.isTrue(isKept());
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest", "SendMessage"]);
      assert.strictEqual(whole.turns[0]?.permissionMode, "askForApproval");
    }),
  );

  it.effect("an approved plan's Permission Mode is undone where its Receipt is not saved", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, presentsAPlanTakenLate);
      yield* untilOpen(client, sessionId, latePlanRequestId);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
      const approve = {
        requestId: newRequestId(),
        sessionId,
        itemId: latePlanRequestId,
        answer: new Approve({}),
      };
      // It fails only where the Turn has lost its mode by then, in the same transaction.
      inDatabase(dataFolder, (db) =>
        db.exec(`CREATE TRIGGER no_receipt BEFORE INSERT ON receipts
                 WHEN EXISTS (SELECT 1 FROM turns WHERE permission_mode IS NULL)
                 BEGIN SELECT RAISE(ABORT, 'No Receipt is saved.'); END`),
      );

      const failed = yield* Effect.exit(client.AnswerRequest(approve));
      const afterTheFailed = yield* wholeOf(client, sessionId);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_receipt"));
      const taken = yield* Effect.exit(client.AnswerRequest(approve));
      const afterTheTaken = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "takesAskForApproval");
      yield* untilSeen(client, () =>
        fixture.seen.emittedReportTags.includes("PermissionModeTaken"),
      );
      const whole = yield* untilAllIsRead(client, sessionId, 1);

      assert.isTrue(Exit.isFailure(failed));
      assert.strictEqual(modeOf(afterTheFailed), "fullAccess");
      assert.isTrue(Exit.isSuccess(taken));
      assert.isNull(modeOf(afterTheTaken));
      assert.strictEqual(modeOf(whole), "askForApproval");
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest", "SendMessage"]);
    }),
  );

  it.effect("a Session's go with it, and its Project's stay", () =>
    Effect.gen(function* () {
      const { client, dataFolder } = yield* openTestHost();
      const sessionId = yield* newSession(client);
      const requestId = newRequestId();
      yield* client.RenameSession({ requestId, sessionId, title: "Mine" });
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const before = receiptsIn(dataFolder);

      yield* client.DeleteSession({ sessionId });
      const after = receiptsIn(dataFolder);

      assert.deepStrictEqual(
        before.map(({ kind }) => kind),
        ["ProjectForFolder", "StartSession", "RenameSession", "SendMessage"],
      );
      assert.deepStrictEqual(after, before.slice(0, 2));
      assert.isTrue(after.every((receipt) => receipt["project_id"] !== null));
    }),
  );

  it.effect("a change of DM Bench's own settings leaves none", () =>
    Effect.gen(function* () {
      const { client, dataFolder } = yield* openTestHost();

      yield* client.ChangeBenchSettings({ notifications: false });

      assert.deepStrictEqual(receiptsIn(dataFolder), []);
    }),
  );
});

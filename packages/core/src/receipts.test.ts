import { assert, describe, it } from "@effect/vitest";
import { Cause, DateTime, Effect, Exit, Fiber, Layer, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { HostClient } from "./client/connection.ts";
import { Database } from "./database/database.ts";
import { coreMigrations, databaseFileName } from "./host.ts";
import { Receipts } from "./receipts.ts";
import { messageRequest } from "./sending/client-requests.ts";
import { refuse } from "./sending/refusals.ts";
import {
  Allow,
  Approve,
  ClientRequestId,
  Deny,
  KeepPlanning,
  ProjectId,
  SessionItemId,
} from "./shapes.ts";
import type { ProjectWithSessions, SessionId, WholeSession } from "./shapes.ts";
import { settingsOf, untilDeclared } from "./test-support/settings.ts";
import {
  asksInTheBackground,
  hostOfItsOwn,
  newSession,
  planRequestId,
  presentsAPlan,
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

const newRequestId = () => ClientRequestId.make(randomUUID());
const newMessageId = () => SessionItemId.make(randomUUID());

const failureOf = <E>(exit: Exit.Exit<unknown, E>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined;

/** Why the request was refused, by its reason or the refusal's name; nothing for a success. */
const refusalOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const failure = failureOf(exit);
  return failure !== undefined && "reason" in failure ? failure.reason : failure?._tag;
};

const twice = <A, E>(ask: () => Effect.Effect<A, E>) =>
  Effect.all([Effect.exit(ask()), Effect.exit(ask())]);

const openTestHost = Effect.fnUntraced(function* (
  fixture: WarmAdapterFixture = warmAdapterFixture(),
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client } = yield* hostOfItsOwn(fixture, dataFolder);
  return { client, dataFolder, fixture };
});

const messagesOf = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "UserMessage" ? [item.content.text] : []));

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

const inDatabase = <A>(dataFolder: string, run: (db: DatabaseSync) => A): A => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    return run(db);
  } finally {
    db.close();
  }
};

const receiptsIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT request_id, session_id, project_id, kind, turn_id FROM receipts")
      .all()
      .map((row) => ({ ...row })),
  );

/** What the Host leaves on the disk when it is ended at this moment: its file and its log. */
const leftByAHostEndedNow = Effect.fnUntraced(function* (dataFolder: string) {
  const left = yield* throwawayDataFolder;
  for (const file of [databaseFileName, `${databaseFileName}-wal`]) {
    if (existsSync(join(dataFolder, file))) {
      copyFileSync(join(dataFolder, file), join(left, file));
    }
  }
  return left;
});

const untilOpen = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  item: SessionItemId,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (whole.items.some(({ closing, id }) => id === item && closing === null)) {
      return;
    }
  }
  return assert.fail("The Session Item did not open.");
});

const untilClosed = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  item: SessionItemId,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (whole.items.some(({ closing, id }) => id === item && closing !== null)) {
      return whole;
    }
  }
  return assert.fail("The Session Item did not close.");
});

/** Gives what was asked before time to reach the stand-in, had it been handed over. */
const settle = (client: HostClient) =>
  Effect.repeat(client.DescribeHost(), { times: 50 }).pipe(Effect.asVoid);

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
      yield* untilEnded(client, sessionId, 1);
      yield* settle(client);
      const whole = yield* wholeOf(client, sessionId);

      assert.isTrue([...started, ...intoTheTurn].every(Exit.isSuccess));
      assert.deepStrictEqual(messagesOf(whole), [worksOn, "And this."]);
      assert.strictEqual(whole.turns.length, 1);
      assert.strictEqual(fixture.starts.length, 1);
      assert.strictEqual(handed(fixture, "SendMessage"), 1);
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
      yield* settle(client);
      const running = yield* wholeOf(client, sessionId);
      const stopsHanded = handed(fixture, "StopTurn");
      yield* client.StopTurn({ sessionId });
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.isTrue([stopped, again].every(Exit.isSuccess));
      assert.isNull(running.turns[1]?.end ?? null);
      assert.strictEqual(stopsHanded, 1);
      assert.strictEqual(whole.turns[1]?.end?.reason, "interrupted");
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
      yield* settle(client);

      assert.isNull((yield* wholeOf(client, sessionId)).turns[0]?.end ?? null);
      assert.strictEqual(handed(fixture, "StopTurn"), 0);
    }),
  );

  it.effect("a Stop of one Background Task and one of all are each handed over once", () =>
    Effect.gen(function* () {
      const { client, fixture } = yield* openTestHost();
      const [one, all] = [yield* newSession(client), yield* newSession(client)];
      for (const sessionId of [one, all]) {
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
      }
      const ofOne = { requestId: newRequestId(), sessionId: one, itemId: taskId };
      const ofAll = { requestId: newRequestId(), sessionId: all };

      const answers = [
        ...(yield* twice(() => client.StopBackgroundTask(ofOne))),
        ...(yield* twice(() => client.StopAllBackgroundTasks(ofAll))),
      ];
      yield* settle(client);

      assert.isTrue(answers.every(Exit.isSuccess));
      assert.strictEqual(handed(fixture, "StopTask"), 2);
    }),
  );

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
      yield* settle(client);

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
      const { client } = yield* openTestHost(warmAdapterFixture("1 second"));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const deletion = { requestId: newRequestId(), sessionId };

      const both = yield* Effect.forkChild(
        Effect.all([client.DeleteSession(deletion), client.DeleteSession(deletion)], {
          concurrency: "unbounded",
        }),
      );
      yield* settle(client);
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
      assert.deepStrictEqual(after, before);
      assert.deepStrictEqual(fixture.seen.inputs, []);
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

  // The Host's stop closes its connections first, so no Client is told this refusal.
  it.effect("for a Host that is stopping keeps no Receipt", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, stopHost } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const sessionId = yield* newSession(client);
      yield* stopHost;
      const request = messageRequest({ sessionId, itemId: newMessageId(), text: "Hello." });
      const database = Database.layer(join(dataFolder, databaseFileName), coreMigrations);

      const kept = yield* Effect.gen(function* () {
        const receipts = yield* Receipts;
        yield* Effect.exit(
          receipts.once(request, () => refuse("hostStopping", "The Host is stopping.")),
        );
        return yield* receipts.answered(request);
      }).pipe(Effect.provide(Receipts.layer.pipe(Layer.provide(database))));

      assert.isTrue(Option.isNone(kept));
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
      yield* settle(client);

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
      yield* settle(client);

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
      yield* settle(client);

      assert.isTrue([first, equal].every(Exit.isSuccess));
      assert.deepStrictEqual([otherWords, noWords, approved].map(refusalOf), [
        "requestNotOpen",
        "requestNotOpen",
        "requestNotOpen",
      ]);
      assert.strictEqual(handed(fixture, "AnswerRequest"), 1);
    }),
  );
});

describe("a Host ended without its clean stop", () => {
  it.effect("right after it answered answers the same requests from their Receipts", () =>
    Effect.gen(function* () {
      const { client, dataFolder } = yield* openTestHost();
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const start = { requestId: newRequestId(), projectId: project.id };
      const row = yield* client.StartSession(start);
      const empty = { requestId: newRequestId(), sessionId: row.id, title: " " };
      const refused = yield* Effect.exit(client.RenameSession(empty));
      const message = { sessionId: row.id, itemId: newMessageId(), text: worksOn };
      yield* client.SendMessage(message);
      const left = yield* leftByAHostEndedNow(dataFolder);

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, left);
      const answers = [
        yield* Effect.exit(again.SendMessage(message)),
        yield* Effect.exit(again.StartSession(start)),
        yield* Effect.exit(again.RenameSession(empty)),
      ];
      yield* settle(again);
      const whole = yield* wholeOf(again, row.id);

      assert.deepStrictEqual(answers, [Exit.void, Exit.succeed(row), refused]);
      assert.deepStrictEqual(messagesOf(whole), [worksOn]);
      assert.deepStrictEqual(
        whole.turns.map((turn) => turn.end?.reason),
        ["hostStopped"],
      );
      assert.strictEqual(next.starts.length, 0);
      assert.strictEqual((yield* rowsOf(again)).length, 1);
    }),
  );

  it.effect("before it saved a request has no Receipt of it and no change, and takes it then", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture(0, () => Effect.never);
      const { client, dataFolder } = yield* openTestHost(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const message = { sessionId, itemId: newMessageId(), text: "Hello again." };
      yield* Effect.forkChild(client.SendMessage(message));
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      const left = yield* leftByAHostEndedNow(dataFolder);

      const next = warmAdapterFixture();
      const { client: again } = yield* hostOfItsOwn(next, left);
      const before = yield* wholeOf(again, sessionId);
      const receipts = receiptsIn(left).map((receipt) => receipt["request_id"]);
      yield* again.SendMessage(message);
      const whole = yield* untilEnded(again, sessionId, 2);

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
      const { client, dataFolder, fixture } = yield* openTestHost();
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
      const told = yield* Queue.unbounded<string>();
      yield* client.OpenList().pipe(
        Stream.runForEach((update) => Queue.offer(told, update._tag)),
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
      yield* settle(client);
      const after = yield* state;
      const handedThen = [...fixture.seen.inputs];
      const toldThen = yield* Queue.size(told);
      inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_receipts"));
      const taken = [
        yield* Effect.exit(client.SendMessage(message)),
        yield* Effect.exit(client.AnswerRequest(answer)),
      ];

      assert.strictEqual(first, "WholeList");
      assert.deepStrictEqual(
        failed.map(({ _tag }) => _tag),
        failed.map(() => "Failure"),
      );
      assert.deepStrictEqual(after, before);
      assert.deepStrictEqual(handedThen, []);
      assert.strictEqual(toldThen, 0);
      assert.deepStrictEqual(
        taken.map(({ _tag }) => _tag),
        ["Success", "Success"],
      );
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

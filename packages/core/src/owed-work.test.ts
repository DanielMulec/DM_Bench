import { assert, describe, it } from "@effect/vitest";
import { Clock, Context, Deferred, Effect, Exit, Layer, Queue, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import { Database } from "./database/database.ts";
import type { ConversationNaming } from "./harness-contract.ts";
import { coreMigrations, owedWorkKind } from "./host.ts";
import { OwedWork } from "./owed-work.ts";
import { Allow, Deny, NoSnapshot, SessionId } from "./shapes.ts";
import type { RequestAnswer, SessionItemId, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";
import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  refusalOf,
} from "./test-support/client-requests.ts";
import {
  repositoryWithAGitThatHangs,
  repositoryWithAGitThatStopsItsHost,
  standInGit,
  withSearchPath,
} from "./test-support/hanging-git.ts";
import { alwaysFails, killableHost } from "./test-support/host-process.ts";
import { held, servedRequests, until } from "./test-support/served-requests.ts";
import {
  access,
  asksInItsTurn,
  asksInTheBackground,
  backgroundTask,
  conversation,
  endsOf,
  hostAt,
  hostOfItsOwn,
  neverReadAtTheGate,
  newSession,
  send,
  startsATask,
  taskId,
  throwawayDataFolder,
  turnRequestId,
  requestId as backgroundRequestId,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const allRows = (dataFolder: string, table: string) =>
  inDatabase(dataFolder, (db) => db.prepare(`SELECT * FROM ${table}`).all());

/** The kinds of work the list holds, the oldest first. */
const owedIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("SELECT kind FROM owed_work ORDER BY id")
      .all()
      .map((row) => row["kind"]),
  );

/** How many pieces the list in the database file holds. */
const listed = (file: string): number => {
  const db = new DatabaseSync(file, { timeout: 5000 });
  const rows = db.prepare("SELECT id FROM owed_work").all();
  db.close();
  return rows.length;
};

/** How the Harness Request closed, and the answer it holds. */
const answerIn = (whole: WholeSession, id: SessionItemId) => {
  const item = whole.items.find((found) => found.id === id);
  return item?.content._tag === "HarnessRequest"
    ? { closing: item.closing, answer: item.content.request.answer }
    : assert.fail("The Session holds no such Harness Request.");
};

const answeredWith = (answer: RequestAnswer) => ({ closing: "completed" as const, answer });

/** The Harness Requests that the Session says were answered without a word of the Harness's. */
const unconfirmedIn = (whole: WholeSession) =>
  whole.items.flatMap(({ content }) =>
    content._tag === "AnswerUnconfirmed" ? [content.request] : [],
  );

const untilWhole = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  is: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (is(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to stand as waited for.");
});

const untilOpen = (client: HostClient, sessionId: SessionId, id: SessionItemId) =>
  untilWhole(client, sessionId, ({ items }) =>
    items.some((item) => item.id === id && item.closing === null),
  );

const titleIn = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT title FROM sessions WHERE id = ?").get(sessionId),
  )?.["title"];

const handedAnswers = (fixture: WarmAdapterFixture) =>
  fixture.seen.inputs.filter((input) => input === "AnswerRequest").length;

/** An adapter's titles: each call answers `made`, and each name written into a file is noted. */
const notingTitles = (made = "Made title") => {
  const asked = new Array<string>();
  const names = new Array<ConversationNaming>();
  return {
    asked,
    names,
    makeTitle: ({ message }: { readonly message: string }) =>
      Effect.sync(() => {
        asked.push(message);
        return made;
      }),
    nameConversation: (naming: ConversationNaming) =>
      Effect.sync(() => {
        names.push(naming);
      }),
  };
};

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const noSnapshot = { _tag: "NoSnapshot", reason: "failed" };

/** Kinds of a Module's: one safe to repeat, whose tries are noted with their time, and one noted. */
const triedKinds = (failing: number) => {
  const tries = new Array<number>();
  const done = new Array<string>();
  const piece = Schema.Struct({ say: Schema.String });
  return {
    tries,
    done,
    fails: owedWorkKind({
      name: "fails",
      atHostStart: "takenUpAgain",
      piece,
      carryOut: (_sessionId, { say }) =>
        Effect.gen(function* () {
          tries.push(yield* Clock.currentTimeMillis);
          return yield* tries.length > failing
            ? Effect.sync(() => void done.push(say))
            : Effect.fail({ message: "This try fails." });
        }),
    }),
    notes: owedWorkKind({
      name: "notes",
      atHostStart: "takenUpAgain",
      piece,
      carryOut: (_sessionId, { say }) => Effect.sync(() => void done.push(say)),
    }),
  };
};

type TriedKinds = ReturnType<typeof triedKinds>;

/** Two Sessions as a Host left them, the first of which owes a piece that fails and one behind it. */
const leftOwing = Effect.fnUntraced(function* (kinds: TriedKinds, triedBefore = 0) {
  const dataFolder = yield* throwawayDataFolder;
  const first = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
  const sessions = [yield* newSession(first.client), yield* newSession(first.client)] as const;
  yield* first.stopHost;
  inDatabase(dataFolder, (db) => {
    const owe = db.prepare(
      "INSERT INTO owed_work (session_id, kind, piece, tries) VALUES (?, ?, ?, ?)",
    );
    const fails = kinds.fails.owes({ say: "failed before" });
    const [behind, elsewhere] = [
      kinds.notes.owes({ say: "behind" }),
      kinds.notes.owes({ say: "elsewhere" }),
    ];
    owe.run(sessions[0], fails.kind, fails.saved, triedBefore);
    owe.run(sessions[0], behind.kind, behind.saved, 0);
    owe.run(sessions[1], elsewhere.kind, elsewhere.saved, 0);
  });
  const startedAt = yield* Clock.currentTimeMillis;
  const { client } = yield* hostOfItsOwn(
    { module: { ...warmAdapterFixture().module, owedWork: [kinds.fails, kinds.notes] } },
    dataFolder,
  );
  return { client, dataFolder, sinceTheStart: () => kinds.tries.map((at) => at - startedAt) };
});

describe("owed work safe to repeat that fails", () => {
  it.effect(
    "is tried again after 100, 200, 400 and 800 ms and then given up, while what is behind it in its Session waits and another Session's does not",
    () =>
      Effect.gen(function* () {
        const kinds = triedKinds(Number.POSITIVE_INFINITY);
        const { client, dataFolder, sinceTheStart } = yield* leftOwing(kinds);
        yield* untilSeen(client, () => kinds.done.length === 1);
        yield* untilSeen(client, () => kinds.tries.length === 1);
        const doneAtFirst = [...kinds.done];

        const triesBeforeEachWaitIsOver = new Array<number>();
        for (const wait of [100, 200, 400, 800]) {
          yield* TestClock.adjust(wait - 1);
          yield* client.DescribeHost();
          triesBeforeEachWaitIsOver.push(kinds.tries.length);
          const tried = kinds.tries.length;
          yield* TestClock.adjust(1);
          yield* untilSeen(client, () => kinds.tries.length === tried + 1);
        }
        yield* untilSeen(client, () => kinds.done.length === 2);
        yield* TestClock.adjust("1 hour");
        yield* client.DescribeHost();

        assert.deepStrictEqual(doneAtFirst, ["elsewhere"]);
        assert.deepStrictEqual(triesBeforeEachWaitIsOver, [1, 2, 3, 4]);
        assert.deepStrictEqual(sinceTheStart(), [0, 100, 300, 700, 1500]);
        assert.deepStrictEqual(kinds.done, ["elsewhere", "behind"]);
        assert.deepStrictEqual(owedIn(dataFolder), []);
      }),
  );

  it.effect("is done once a try goes through, and what is behind it follows", () =>
    Effect.gen(function* () {
      const kinds = triedKinds(2);
      const { client, sinceTheStart } = yield* leftOwing(kinds);

      yield* untilDoneOnTheClock(client, () => kinds.done.length === 3);
      yield* TestClock.adjust("1 hour");
      yield* client.DescribeHost();

      assert.deepStrictEqual(kinds.done, ["elsewhere", "failed before", "behind"]);
      assert.deepStrictEqual(sinceTheStart(), [0, 100, 300]);
    }),
  );

  it.effect("is tried five times in all, those before a restart among them", () =>
    Effect.gen(function* () {
      const kinds = triedKinds(Number.POSITIVE_INFINITY);
      const { client, dataFolder } = yield* leftOwing(kinds, 3);

      yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);
      yield* TestClock.adjust("1 hour");
      yield* client.DescribeHost();

      assert.lengthOf(kinds.tries, 2);
    }),
  );

  it.effect(
    "may leave another piece in its place as it is given up, which has tries of its own",
    () =>
      Effect.gen(function* () {
        const kinds = triedKinds(7);
        const failsFirst = {
          ...kinds.fails,
          onGivenUp: (_sessionId: SessionId, saved: string) =>
            Effect.succeed(
              saved === kinds.fails.owes({ say: "in its place" }).saved
                ? undefined
                : kinds.fails.owes({ say: "in its place" }),
            ),
        };
        const { client, dataFolder } = yield* leftOwing({ ...kinds, fails: failsFirst });
        yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(kinds.done, ["elsewhere", "in its place", "behind"]);
        assert.lengthOf(kinds.tries, 8);
      }),
  );
});

/** A Module's kind of owed work whose pieces wait until the test lets them go. */
const heldList = (name = "held", besideTheRest = false) => {
  const goesOn = Deferred.makeUnsafe<void>();
  let begun = false;
  const kind = owedWorkKind({
    name,
    atHostStart: "cancelled",
    besideTheRest,
    piece: Schema.Struct({}),
    carryOut: () =>
      Effect.suspend(() => {
        begun = true;
        return Deferred.await(goesOn);
      }),
  });
  return {
    kind,
    /** Has the Session's list stand still behind a piece, which the next work saved wakes. */
    hold: (dataFolder: string, sessionId: SessionId) => {
      const { saved } = kind.owes({});
      inDatabase(dataFolder, (db) =>
        db
          .prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)")
          .run(sessionId, name, saved),
      );
    },
    begun: () => begun,
    letGo: Deferred.succeed(goesOn, undefined),
  };
};

const isOpenIn = (dataFolder: string, id: SessionItemId) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT closing FROM session_items WHERE id = ?").get(id),
  )?.["closing"] === null;

/** The database at the file, whose looks at the list `afterTheLook` holds once each has read it. */
const pausedAtTheList = (file: string, afterTheLook: () => Effect.Effect<void>) =>
  Layer.effect(
    Database,
    Effect.map(
      Database,
      (sql) =>
        new Proxy(sql, {
          apply: (target, _self, [asked, ...values]: [TemplateStringsArray, ...Array<unknown>]) => {
            const statement = target(asked, ...values);
            return asked.join("").includes("available_at FROM owed_work")
              ? Effect.tap(statement, () => Effect.suspend(afterTheLook))
              : statement;
          },
        }),
    ),
  ).pipe(Layer.provide(Database.layer(file, coreMigrations)));

describe("a piece lost with the Harness's stream", () => {
  it.effect("is carried out once, also where the list was read right before it left it", () =>
    Effect.gen(function* () {
      const file = join(yield* throwawayDataFolder, "list.sqlite");
      const begun = new Array<string>();
      const waiting = (name: string, besideTheRest: boolean) => {
        const goesOn = Deferred.makeUnsafe<void>();
        const kind = owedWorkKind({
          name,
          atHostStart: "cancelled",
          besideTheRest,
          piece: Schema.Struct({}),
          carryOut: () =>
            Effect.suspend(() => {
              begun.push(name);
              return Deferred.await(goesOn);
            }),
        });
        return { kind, goesOn: Deferred.succeed(goesOn, undefined) };
      };
      const [once, beside] = [waiting("once", false), waiting("beside", true)];
      let look: ReturnType<typeof held> | null = null;
      const services = yield* Layer.build(
        OwedWork.layer([once.kind, beside.kind], 0).pipe(
          Layer.provide(pausedAtTheList(file, () => look?.pass ?? Effect.void)),
        ),
      );
      const owedWork = Context.get(services, OwedWork);
      const sessionId = SessionId.make("a-session");
      yield* owedWork.owe(sessionId, once.kind.owes({}));
      yield* owedWork.owe(sessionId, beside.kind.owes({}));
      yield* owedWork.wake(sessionId);
      yield* until(() => begun.length === 2);

      const looking = held();
      look = looking;
      yield* beside.goesOn;
      yield* looking.reached;
      const asItWasRead = listed(file);
      yield* once.goesOn;
      yield* Effect.forEach(Array.from({ length: 1000 }), () => Effect.yieldNow);
      yield* looking.letGo;
      yield* until(() => listed(file) === 0);

      assert.strictEqual(asItWasRead, 1);
      assert.deepStrictEqual(begun, ["once", "beside"]);
    }),
  );
});

describe("an answer on its way while the list is read", () => {
  it.effect("is offered to its Harness Adapter once, also while the Harness confirms nothing", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      fixture.takeAnswersClosingNothing();
      const dataFolder = yield* throwawayDataFolder;
      const [before, beside] = [heldList("before"), heldList("beside", true)];
      let look: ReturnType<typeof held> | null = null;
      const host = yield* servedRequests(fixture.module, dataFolder, {
        owedWork: [before.kind, beside.kind],
        database: (file) => pausedAtTheList(file, () => look?.pass ?? Effect.void),
      });
      const [sessionId, other] = [yield* host.session, yield* host.session];
      yield* host.send(0, "1", { sessionId, itemId: newMessageId(), text: asksInItsTurn });
      yield* until(() => isOpenIn(dataFolder, turnRequestId) && owedIn(dataFolder).length === 0);
      before.hold(dataFolder, sessionId);
      beside.hold(dataFolder, sessionId);
      yield* host.ask(0, "2", "AnswerRequest", {
        requestId: newRequestId(),
        sessionId,
        itemId: turnRequestId,
        answer: { _tag: "Allow" },
      });
      yield* until(() => before.begun() && beside.begun() && owedIn(dataFolder).length === 3);

      // Another Session's message has the permit that the answer needs, while its first mark is saved.
      const mark = held();
      host.holding.nextMark = mark;
      yield* host.send(0, "3", { sessionId: other, itemId: newMessageId(), text: worksOn });
      yield* mark.reached;
      yield* before.letGo;
      yield* until(() => !owedIn(dataFolder).includes("before"));
      yield* Effect.forEach(Array.from({ length: 1000 }), () => Effect.yieldNow);
      const looking = held();
      look = looking;
      yield* beside.letGo;
      yield* looking.reached;
      const asItWasRead = owedIn(dataFolder);
      host.holding.nextMark = null;
      yield* mark.letGo;
      yield* until(() => handedAnswers(fixture) === 1);
      yield* Effect.forEach(Array.from({ length: 1000 }), () => Effect.yieldNow);
      look = null;
      yield* looking.letGo;
      yield* until(() => owedIn(dataFolder).length === 0);
      yield* Effect.forEach(Array.from({ length: 1000 }), () => Effect.yieldNow);

      assert.include(asItWasRead, "answerRequest");
      assert.strictEqual(handedAnswers(fixture), 1);
      assert.isFalse(isOpenIn(dataFolder, turnRequestId));
    }),
  );
});

/** What the list holds of its oldest piece. */
const firstOwedIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT kind, piece, tries, available_at FROM owed_work ORDER BY id LIMIT 1").get(),
  );

/** Two pieces on a Session's list, one of which no try goes through, as a killable Host takes them. */
const failingWithOneBehind = Effect.fnUntraced(function* (triedBefore: number) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, kill, untilOwedWorkGivenUp } = yield* killableHost(dataFolder, "theClock");
  const sessionId = yield* newSession(client);
  const kinds = triedKinds(0);
  const [fails, behind] = [alwaysFails.owes({}), kinds.notes.owes({ say: "behind" })];
  inDatabase(dataFolder, (db) => {
    const owe = db.prepare(
      "INSERT INTO owed_work (session_id, kind, piece, tries) VALUES (?, ?, ?, ?)",
    );
    owe.run(sessionId, fails.kind, fails.saved, triedBefore);
    owe.run(sessionId, behind.kind, behind.saved, 0);
  });
  yield* client.RenameSession({ sessionId, title: "Wakes the list" });
  const tries = new Array<number>();
  const givenUp = new Array<string>();
  const again = alwaysFails.kind({
    atHostStart: "takenUpAgain",
    carryOut: () =>
      Effect.flatMap(Clock.currentTimeMillis, (now) => Effect.sync(() => void tries.push(now))),
    onGivenUp: () => Effect.sync(() => void givenUp.push("given up")),
  });
  const nextStart = Effect.map(
    hostOfItsOwn(
      { module: { ...warmAdapterFixture().module, owedWork: [again, kinds.notes] } },
      dataFolder,
    ),
    ({ client: next }) => next,
  );
  return {
    client,
    dataFolder,
    done: kinds.done,
    givenUp,
    kill,
    nextStart,
    tries,
    untilOwedWorkGivenUp,
  };
});

describe("a Host killed while owed work is tried again", { timeout: 30_000 }, () => {
  it.effect(
    "in the wait before a next try waits out what is left of it at its next start, and what is behind waits with it",
    () =>
      Effect.gen(function* () {
        const left = yield* failingWithOneBehind(3);
        const { dataFolder, done, kill, nextStart, tries } = left;
        yield* untilThere(
          left.client,
          () => typeof firstOwedIn(dataFolder)?.["available_at"] === "number",
        );
        yield* kill;
        const waiting = firstOwedIn(dataFolder);
        const availableAt = Number(waiting?.["available_at"]);

        yield* TestClock.setTime(availableAt - 300);
        const client = yield* nextStart;
        yield* client.DescribeHost();
        yield* TestClock.adjust(299);
        yield* client.DescribeHost();
        const early = [tries.length, done.length];
        yield* TestClock.adjust(1);
        yield* untilSeen(client, () => done.length === 1);

        assert.strictEqual(waiting?.["tries"], 4);
        assert.deepStrictEqual(early, [0, 0]);
        assert.deepStrictEqual(tries, [availableAt]);
        assert.deepStrictEqual(done, ["behind"]);
        assert.deepStrictEqual(owedIn(dataFolder), []);
      }),
  );

  it.effect(
    "right after its fifth try failed gives it up at its next start, and tries it no more",
    () =>
      Effect.gen(function* () {
        const left = yield* failingWithOneBehind(4);
        const { dataFolder, done, givenUp, kill, nextStart, tries, untilOwedWorkGivenUp } = left;
        yield* untilOwedWorkGivenUp;
        yield* kill;
        const failed = firstOwedIn(dataFolder);

        const client = yield* nextStart;
        yield* untilSeen(client, () => done.length === 1);
        yield* TestClock.adjust("1 hour");
        yield* client.DescribeHost();

        assert.strictEqual(failed?.["tries"], 5);
        assert.deepStrictEqual(givenUp, ["given up"]);
        assert.deepStrictEqual(tries, []);
        assert.deepStrictEqual(owedIn(dataFolder), []);
      }),
  );
});

/** The Host's requests, served on the stand-in below the Core whose stream stays open. */
const servedOn = Effect.fnUntraced(function* (
  fixture: WarmAdapterFixture,
  around: Parameters<typeof servedRequests>[2] = {},
) {
  const dataFolder = yield* throwawayDataFolder;
  return { dataFolder, ...(yield* servedRequests(fixture.module, dataFolder, around)) };
});

describe("the order of what a Session owes", () => {
  it.effect("makes its title while the hand-over of its first message is under way", () =>
    Effect.gen(function* () {
      const titles = notingTitles();
      const fixture = warmAdapterFixture(undefined, undefined, titles);
      const { dataFolder, holdAnswer, send: ask, session } = yield* servedOn(fixture);
      const sessionId = yield* session;
      const answer = holdAnswer("1");

      yield* ask(0, "1", { sessionId, itemId: newMessageId(), text: "Hello." });
      yield* answer.reached;
      yield* until(() => titleIn(dataFolder, sessionId) === "Made title");
      const handedMeanwhile = fixture.starts.length;
      const owedMeanwhile = owedIn(dataFolder);
      yield* answer.letGo;
      yield* until(() => fixture.starts.length === 1);

      assert.strictEqual(handedMeanwhile, 0);
      assert.deepStrictEqual(owedMeanwhile, ["handOver", "nameIntoFile"]);
      assert.deepStrictEqual(titles.asked, ["Hello."]);
    }),
  );

  it.effect(
    "lets a Stop of the Turn, and one of a Background Task, act before a message that waits to go into the running Turn",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { ask, dataFolder, holdAnswer, send: say, session } = yield* servedOn(fixture);
        const sessionId = yield* session;
        const further = newMessageId();
        const answer = holdAnswer("3");
        yield* say(0, "1", { sessionId, itemId: newMessageId(), text: startsATask });
        yield* until(() => allRows(dataFolder, "turns")[0]?.["end_reason"] === "completed");
        yield* say(0, "2", { sessionId, itemId: newMessageId(), text: worksOn });
        yield* until(() => fixture.seen.inputs.length === 1 && owedIn(dataFolder).length === 0);
        yield* say(0, "3", { sessionId, itemId: further, text: "And this." });
        yield* answer.reached;
        const owedMeanwhile = owedIn(dataFolder);

        yield* ask(1, "4", "StopBackgroundTask", {
          requestId: newRequestId(),
          sessionId,
          itemId: taskId,
        });
        yield* until(() => fixture.seen.inputs.includes("StopTask"));
        yield* ask(1, "5", "StopTurn", { requestId: newRequestId(), sessionId });
        yield* until(() => fixture.seen.inputs.includes("StopTurn"));
        yield* until(() => fixture.seen.open === 0);
        yield* answer.letGo;
        yield* until(() => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedMeanwhile, ["handOver"]);
        assert.deepStrictEqual(fixture.seen.inputs, [
          `StartTurn ${worksOn}`,
          "StopTask",
          "StopTurn",
        ]);
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
      }),
  );
});

/** A Host whose lists the test can hold, with a Client of it and a Session. */
const hostWithAHeldList = Effect.fnUntraced(function* (fixture: WarmAdapterFixture) {
  const list = heldList();
  const dataFolder = yield* throwawayDataFolder;
  const { client } = yield* hostOfItsOwn(
    { module: { ...fixture.module, owedWork: [list.kind] } },
    dataFolder,
  );
  const sessionId = yield* newSession(client);
  return { client, dataFolder, list, sessionId };
});

const namingOnItsStream = () => {
  const { makeTitle: _none, ...titles } = notingTitles();
  return {
    titles,
    fixture: warmAdapterFixture(undefined, undefined, { ...titles, namesOnStream: true }),
  };
};

describe("a Stop, among what its Session owes", () => {
  it.effect(
    "reaches the Harness past a message that waits, also with a title between the two, and that message is never handed over",
    () =>
      Effect.gen(function* () {
        const { fixture } = namingOnItsStream();
        const { ask, dataFolder, holdAnswer, send: say, session } = yield* servedOn(fixture);
        const sessionId = yield* session;
        const further = newMessageId();
        const answer = holdAnswer("2");
        yield* say(0, "1", { sessionId, itemId: newMessageId(), text: worksOn });
        yield* until(() => fixture.starts.length === 1 && owedIn(dataFolder).length === 0);
        fixture.holdTheStop();
        yield* say(0, "2", { sessionId, itemId: further, text: "And this." });
        yield* answer.reached;
        yield* ask(1, "3", "RenameSession", {
          requestId: newRequestId(),
          sessionId,
          title: "Mine",
        });
        yield* until(() => owedIn(dataFolder).length === 2);
        const owedMeanwhile = owedIn(dataFolder);

        yield* ask(1, "4", "StopTurn", { requestId: newRequestId(), sessionId });
        yield* until(() => fixture.seen.inputs.includes("StopTurn"));
        const inputs = [...fixture.seen.inputs];
        yield* Queue.offer(fixture.control, "stopEnds");
        yield* until(() => fixture.seen.open === 0);
        yield* answer.letGo;
        yield* until(() => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedMeanwhile, ["handOver", "nameOnStream"]);
        assert.deepStrictEqual(inputs, ["StopTurn"]);
        assert.strictEqual(knownOf(dataFolder, further), "never handed over");
      }),
  );

  it.effect(
    "of a Background Task reaches the Harness while it gives no answer to a title, before that is given up",
    () =>
      Effect.gen(function* () {
        const { fixture } = namingOnItsStream();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        yield* client.RenameSession({ sessionId, title: "Mine" });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("NameConversation"));

        yield* client.StopBackgroundTask({ sessionId, itemId: taskId });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTask"));

        assert.deepStrictEqual(fixture.seen.inputs, ["NameConversation", "StopTask"]);
        assert.deepStrictEqual(owedIn(dataFolder), ["nameOnStream"]);
      }),
  );

  it.effect(
    "of a Background Task takes an answer saved before it along past a message that waits, and reaches the Harness behind that answer, while the message stays and follows",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        fixture.takeAnswersClosingNothing();
        const { ask, dataFolder, holdAnswer, send: say, session } = yield* servedOn(fixture);
        const sessionId = yield* session;
        const further = newMessageId();
        const sent = holdAnswer("3");
        yield* say(0, "1", { sessionId, itemId: newMessageId(), text: startsATask });
        yield* until(() => allRows(dataFolder, "turns")[0]?.["end_reason"] === "completed");
        yield* say(0, "2", { sessionId, itemId: newMessageId(), text: worksOn });
        yield* until(() => fixture.seen.inputs.length === 1 && owedIn(dataFolder).length === 0);
        yield* say(0, "3", { sessionId, itemId: further, text: "And this." });
        yield* sent.reached;
        yield* Queue.offer(fixture.control, "asks");
        yield* until(() => isOpenIn(dataFolder, backgroundRequestId));
        yield* ask(1, "4", "AnswerRequest", {
          requestId: newRequestId(),
          sessionId,
          itemId: backgroundRequestId,
          answer: { _tag: "Allow" },
        });
        yield* until(() => !isOpenIn(dataFolder, backgroundRequestId));
        yield* Effect.forEach(Array.from({ length: 1000 }), () => Effect.yieldNow);
        const [owedBefore, inputsBefore] = [owedIn(dataFolder), [...fixture.seen.inputs]];

        yield* ask(1, "5", "StopBackgroundTask", {
          requestId: newRequestId(),
          sessionId,
          itemId: taskId,
        });
        yield* until(() => fixture.seen.inputs.includes("StopTask"));
        yield* until(() => owedIn(dataFolder).length === 1);
        const [owedBehind, sentIntoBefore] = [owedIn(dataFolder), [...fixture.seen.sentInto]];
        yield* sent.letGo;
        yield* until(() => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedBefore, ["handOver", "answerRequest"]);
        assert.deepStrictEqual(inputsBefore, [`StartTurn ${worksOn}`]);
        assert.deepStrictEqual(owedBehind, ["handOver"]);
        assert.deepStrictEqual(sentIntoBefore, []);
        assert.deepStrictEqual(fixture.seen.inputs, [
          `StartTurn ${worksOn}`,
          "AnswerRequest",
          "StopTask",
          "SendMessage",
        ]);
        assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
      }),
  );

  it.effect(
    "of a Background Task is taken by the Harness Adapter behind an answer offered to it before, also while a message holds up what else the stream is to hand over",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        fixture.takeAnswersClosingNothing();
        const list = heldList();
        const served = yield* servedOn(fixture, { owedWork: [list.kind] });
        const { ask, dataFolder, holdAnswer, send: say, session } = served;
        const sessionId = yield* session;
        const sent = holdAnswer("3");
        yield* say(0, "1", { sessionId, itemId: newMessageId(), text: worksOnThenReads });
        yield* until(() => fixture.starts.length === 1 && owedIn(dataFolder).length === 0);
        yield* Queue.offerAll(fixture.control, [backgroundTask(null), "asks"]);
        yield* until(() => isOpenIn(dataFolder, backgroundRequestId));
        list.hold(dataFolder, sessionId);
        yield* ask(1, "2", "AnswerRequest", {
          requestId: newRequestId(),
          sessionId,
          itemId: backgroundRequestId,
          answer: { _tag: "Allow" },
        });
        yield* until(() => owedIn(dataFolder).length === 2);
        yield* say(0, "3", { sessionId, itemId: newMessageId(), text: "And this." });
        yield* sent.reached;
        const owedAtFirst = owedIn(dataFolder);

        yield* list.letGo;
        yield* until(() => owedIn(dataFolder).length === 1);
        const owedOnceOffered = owedIn(dataFolder);
        yield* ask(1, "4", "StopBackgroundTask", {
          requestId: newRequestId(),
          sessionId,
          itemId: taskId,
        });
        yield* until(() => served.out.some(({ id }) => id === "4"));
        yield* until(() => owedIn(dataFolder).length === 1);
        const takenBefore = [...fixture.seen.inputs];
        yield* fixture.openTheGate;
        yield* until(() => fixture.seen.inputs.length === 2);
        const [takenBehind, owedBehind] = [[...fixture.seen.inputs], owedIn(dataFolder)];
        yield* sent.letGo;
        yield* until(() => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedAtFirst, ["held", "answerRequest", "handOver"]);
        assert.deepStrictEqual(owedOnceOffered, ["handOver"]);
        assert.deepStrictEqual(takenBefore, []);
        assert.deepStrictEqual(takenBehind, ["AnswerRequest", "StopTask"]);
        assert.deepStrictEqual(owedBehind, ["handOver"]);
        assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest", "StopTask", "SendMessage"]);
      }),
  );

  it.effect("lets an answer saved before it go to the Harness first", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client, dataFolder, list, sessionId } = yield* hostWithAHeldList(fixture);
      yield* send(client, sessionId, asksInItsTurn);
      yield* untilOpen(client, sessionId, turnRequestId);
      list.hold(dataFolder, sessionId);

      yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
      yield* client.StopTurn({ sessionId });
      yield* client.DescribeHost();
      const [inputsWhileHeld, owedWhileHeld] = [[...fixture.seen.inputs], owedIn(dataFolder)];
      yield* list.letGo;
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.deepStrictEqual(inputsWhileHeld, []);
      assert.deepStrictEqual(owedWhileHeld, ["held", "answerRequest", "stopTurn"]);
      assert.deepStrictEqual(fixture.seen.inputs, ["AnswerRequest", "StopTurn"]);
      assert.deepStrictEqual(answerIn(whole, turnRequestId), answeredWith(new Allow({})));
      assert.deepStrictEqual(unconfirmedIn(whole), []);
      assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
    }),
  );

  it.effect(
    "of a Background Task is saved with the Turn that holds the task, and is handed over for that Turn's alone",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, dataFolder, list, sessionId } = yield* hostWithAHeldList(fixture);
        yield* send(client, sessionId, startsATask);
        const { turns } = yield* untilEnded(client, sessionId, 1);
        list.hold(dataFolder, sessionId);
        const requestId = newRequestId();
        yield* client.StopBackgroundTask({ requestId, sessionId, itemId: taskId });
        const saved = inDatabase(dataFolder, (db) => ({
          piece: db.prepare("SELECT piece FROM owed_work WHERE kind = 'stopTasks'").get()?.[
            "piece"
          ],
          turn: db.prepare("SELECT turn_id FROM receipts WHERE request_id = ?").get(requestId)?.[
            "turn_id"
          ],
        }));
        inDatabase(dataFolder, (db) =>
          db
            .prepare("UPDATE owed_work SET piece = json_set(piece, '$.tasks[0].turn', 'another')")
            .run(),
        );
        yield* list.letGo;
        yield* untilSeen(client, () => owedIn(dataFolder).length === 0);
        yield* client.DescribeHost();

        assert.deepStrictEqual(JSON.parse(String(saved.piece)), {
          tasks: [{ task: taskId, turn: turns[0]?.id }],
        });
        assert.strictEqual(saved.turn, turns[0]?.id);
        assert.deepStrictEqual(fixture.seen.inputs, []);
      }),
  );
});

describe("an answer to a Harness Request", () => {
  for (const [why, before, afterwards] of [
    [
      "its Harness Adapter cannot hand over",
      (fixture: WarmAdapterFixture) => fixture.takeNoAnswer(),
      undefined,
    ],
    [
      "the Harness gave up as it came",
      (fixture: WarmAdapterFixture) => fixture.takeAnswersClosingNothing(),
      "givesTheRequestUp",
    ],
    [
      "gets no word before its stream ends",
      (fixture: WarmAdapterFixture) => fixture.takeAnswersClosingNothing(),
      "ends",
    ],
  ] as const) {
    it.effect(
      `that ${why} stays as the answer of the closed request, the Session says it was not confirmed, and no later stream is handed it`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const { client } = yield* hostOfItsOwn(fixture);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, asksInItsTurn);
          yield* untilOpen(client, sessionId, turnRequestId);
          before(fixture);
          const answer = { sessionId, itemId: turnRequestId, answer: new Allow({}) };

          yield* client.AnswerRequest(answer);
          yield* untilSeen(client, () => handedAnswers(fixture) === 1);
          if (afterwards !== undefined) {
            yield* Queue.offer(fixture.control, afterwards);
          }
          const told = yield* untilWhole(
            client,
            sessionId,
            (whole) => unconfirmedIn(whole).length > 0,
          );
          const again = yield* Effect.exit(client.AnswerRequest(answer));
          const other = yield* Effect.exit(
            client.AnswerRequest({ ...answer, answer: new Deny({ words: null }) }),
          );
          if (afterwards !== "ends") {
            yield* Queue.offer(fixture.control, "ends");
          }
          yield* untilEnded(client, sessionId, 1);
          yield* send(client, sessionId, "Next.");
          const whole = yield* untilEnded(client, sessionId, 2);

          assert.deepStrictEqual(answerIn(told, turnRequestId), answeredWith(new Allow({})));
          assert.deepStrictEqual(answerIn(whole, turnRequestId), answeredWith(new Allow({})));
          assert.deepStrictEqual(unconfirmedIn(whole), [turnRequestId]);
          assert.isTrue(Exit.isSuccess(again));
          assert.strictEqual(refusalOf(other), "requestNotOpen");
          assert.strictEqual(fixture.seen.opened, 2);
          assert.strictEqual(handedAnswers(fixture), 1);
        }),
    );
  }

  for (const [why, itThen] of [
    ["the Harness closes with another answer", "recordsADenial"],
    ["the Harness never confirms before its Background Task ends", "closesTheTask"],
  ] as const) {
    it.effect(
      `that ${why} stays as the user gave it, and the Session says so at once, while its stream goes on`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const { client } = yield* hostOfItsOwn(fixture);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, asksInTheBackground);
          yield* untilOpen(client, sessionId, backgroundRequestId);
          fixture.takeAnswersClosingNothing();
          yield* client.AnswerRequest({
            sessionId,
            itemId: backgroundRequestId,
            answer: new Allow({}),
          });
          yield* untilSeen(client, () => handedAnswers(fixture) === 1);
          const before = yield* wholeOf(client, sessionId);

          yield* Queue.offer(fixture.control, itThen);
          const told = yield* untilWhole(
            client,
            sessionId,
            (whole) => unconfirmedIn(whole).length > 0,
          );

          assert.deepStrictEqual(unconfirmedIn(before), []);
          assert.deepStrictEqual(answerIn(told, backgroundRequestId), answeredWith(new Allow({})));
          assert.deepStrictEqual(unconfirmedIn(told), [backgroundRequestId]);
          assert.strictEqual(fixture.seen.open, 1);
        }),
    );
  }

  it.effect("that the Harness takes leaves no such line", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      yield* untilOpen(client, sessionId, backgroundRequestId);

      yield* client.AnswerRequest({
        sessionId,
        itemId: backgroundRequestId,
        answer: new Allow({}),
      });
      yield* untilSeen(client, () => handedAnswers(fixture) === 1);
      yield* Queue.offer(fixture.control, "ends");
      yield* untilSeen(client, () => fixture.seen.open === 0);
      yield* client.DescribeHost();
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(answerIn(whole, backgroundRequestId), answeredWith(new Allow({})));
      assert.deepStrictEqual(unconfirmedIn(whole), []);
    }),
  );
});

/** Its Harness Adapter names conversations only in their files, and fails where `fails` says so. */
const failingToName = (fails: (name: string) => Effect.Effect<boolean>) =>
  warmAdapterFixture(undefined, undefined, {
    nameConversation: ({ name }) =>
      Effect.flatMap(
        Effect.suspend(() => fails(name)),
        (failed) =>
          failed
            ? Effect.fail({ _tag: "ConversationNotNamed" as const, message: "Not now." })
            : Effect.void,
      ),
  });

describe("a title on its way to an open stream", () => {
  it.effect(
    "is written into the conversation's file once that stream has ended without an answer, once",
    () =>
      Effect.gen(function* () {
        const { makeTitle: _none, ...titles } = notingTitles();
        const fixture = warmAdapterFixture(undefined, undefined, {
          ...titles,
          namesOnStream: true,
        });
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* client.RenameSession({ sessionId, title: "Mine" });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("NameConversation"));
        yield* Queue.offer(fixture.control, "ends");
        yield* untilSeen(client, () => titles.names.length === 1);
        yield* TestClock.adjust("1 minute");
        yield* client.DescribeHost();

        assert.deepStrictEqual(titles.names, [
          {
            conversationId: conversation,
            workingFolder: "/Users/someone/code/app",
            name: "Mine",
          },
        ]);
      }),
  );

  it.effect(
    "that a stream of another Permission Mode replaces is written into the conversation's file once, before the new stream opens, which is handed no title",
    () =>
      Effect.gen(function* () {
        const { titles, fixture } = namingOnItsStream();
        const streamsAtEachWrite = new Array<number>();
        const replaced = {
          ...fixture,
          module: {
            ...fixture.module,
            harnessAdapter: () => {
              const adapter = fixture.module.harnessAdapter();
              return {
                ...adapter,
                nameConversation: (naming: ConversationNaming) =>
                  Effect.suspend(() => {
                    streamsAtEachWrite.push(fixture.seen.opened);
                    return titles.nameConversation(naming);
                  }),
                runTurn: (...asked: Parameters<typeof adapter.runTurn>) => ({
                  ...adapter.runTurn(...asked),
                  takesTurn: () => Effect.succeed(false),
                }),
              };
            },
          },
        };
        const { client, dataFolder, list, sessionId } = yield* hostWithAHeldList(replaced);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        list.hold(dataFolder, sessionId);
        yield* client.RenameSession({ sessionId, title: "Mine" });
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        yield* send(client, sessionId, "Next.");
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* untilSeen(client, () => owedIn(dataFolder).length === 4);
        const owedWhileHeld = owedIn(dataFolder);
        const startedWhileHeld = fixture.starts.length;
        const heldAt = yield* Clock.currentTimeMillis;
        yield* list.letGo;
        yield* untilEnded(client, sessionId, 2);
        const waited = (yield* Clock.currentTimeMillis) - heldAt;
        yield* Queue.offer(fixture.control, "ends");
        yield* untilSeen(client, () => fixture.seen.open === 0 && owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedWhileHeld, ["held", "nameOnStream", "handOver", "nameIntoFile"]);
        assert.strictEqual(startedWhileHeld, 1);
        assert.strictEqual(waited, 0);
        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.deepStrictEqual(
          titles.names.map(({ name }) => name),
          ["Mine"],
        );
        assert.deepStrictEqual(streamsAtEachWrite, [1]);
        assert.strictEqual(fixture.seen.opened, 2);
      }),
  );

  for (const [when, during] of [
    ["once all its tries failed", false],
    ["during the last of its tries", true],
  ] as const) {
    it.effect(
      `is tried five times in the conversation's file in all, also where another was given right before it, and one given ${when} is written`,
      () =>
        Effect.gen(function* () {
          const tried = new Array<string>();
          const lastTry = held();
          const fixture = failingToName((name) => {
            tried.push(name);
            const fails = name !== "Third";
            return tried.length === 5 && during
              ? Effect.as(lastTry.pass, fails)
              : Effect.succeed(fails);
          });
          const dataFolder = yield* throwawayDataFolder;
          const { client } = yield* hostOfItsOwn(fixture, dataFolder);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, "Hello.");
          yield* untilEnded(client, sessionId, 1);
          yield* client.RenameSession({ sessionId, title: "First" });
          yield* client.RenameSession({ sessionId, title: "Second" });
          const owedWhileItsStreamHoldsIt = owedIn(dataFolder);
          yield* Queue.offer(fixture.control, "ends");
          yield* untilDoneOnTheClock(client, () => tried.length === 5);
          if (during) {
            yield* lastTry.reached;
            yield* client.RenameSession({ sessionId, title: "Third" });
            yield* lastTry.letGo;
          }
          yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);
          yield* TestClock.adjust("1 hour");
          yield* client.DescribeHost();
          const triedByThen = [...tried];
          if (!during) {
            yield* client.RenameSession({ sessionId, title: "Third" });
          }
          yield* untilSeen(client, () => owedIn(dataFolder).length === 0);
          yield* send(client, sessionId, "Next.");
          yield* untilEnded(client, sessionId, 2);
          yield* Queue.offer(fixture.control, "ends");
          yield* untilSeen(client, () => fixture.seen.open === 0);
          yield* client.DescribeHost();

          const ofTheSecond = Array.from({ length: 5 }, () => "Second");
          assert.deepStrictEqual(owedWhileItsStreamHoldsIt, ["nameIntoFile", "nameIntoFile"]);
          assert.deepStrictEqual(triedByThen, during ? [...ofTheSecond, "Third"] : ofTheSecond);
          assert.deepStrictEqual(tried, [...ofTheSecond, "Third"]);
        }),
    );
  }

  it.effect(
    "that no try could write is tried no more for a second piece that owes the same title, and is again once the same words are given anew",
    () =>
      Effect.gen(function* () {
        const tried = new Array<string>();
        const fixture = failingToName((name) =>
          Effect.sync(() => {
            tried.push(name);
            return tried.length <= 5;
          }),
        );
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* client.RenameSession({ sessionId, title: "Mine" });
        inDatabase(dataFolder, (db) =>
          db.exec(
            "INSERT INTO owed_work (session_id, kind, piece) SELECT session_id, kind, piece FROM owed_work",
          ),
        );
        const owedTwice = owedIn(dataFolder);
        yield* Queue.offer(fixture.control, "ends");
        yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);
        const triedForTheFirst = tried.length;
        yield* client.RenameSession({ sessionId, title: "Mine" });
        yield* untilSeen(client, () => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(owedTwice, ["nameIntoFile", "nameIntoFile"]);
        assert.strictEqual(triedForTheFirst, 5);
        assert.lengthOf(tried, 6);
      }),
  );

  it.effect(
    "that no try could write is tried no more in another conversation the Harness goes on in, and the next one given is",
    () =>
      Effect.gen(function* () {
        const tried = new Array<string>();
        const fixture = failingToName((name) =>
          Effect.sync(() => {
            tried.push(name);
            return name === "Mine";
          }),
        );
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* client.RenameSession({ sessionId, title: "Mine" });
        yield* Queue.offer(fixture.control, "ends");
        yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);
        const triedInTheFirst = tried.length;

        yield* send(client, sessionId, worksOn);
        yield* Queue.offerAll(fixture.control, [
          { _tag: "ResumePositionMoved", conversationId: "another-conversation", position: "p" },
          "endsItsTurn",
          "ends",
        ]);
        yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);
        yield* TestClock.adjust("1 hour");
        yield* client.DescribeHost();
        const triedInAll = tried.length;
        const conversations = allRows(dataFolder, "harness_conversations").map(
          (row) => row["conversation_id"],
        );
        yield* client.RenameSession({ sessionId, title: "Next" });
        yield* untilSeen(client, () => owedIn(dataFolder).length === 0);

        assert.strictEqual(triedInTheFirst, 5);
        assert.deepStrictEqual(conversations, [conversation, "another-conversation"]);
        assert.strictEqual(triedInAll, 5);
        assert.deepStrictEqual(tried.slice(5), ["Next"]);
      }),
  );

  it.effect("goes into the conversation's file at a second try where the first failed", () =>
    Effect.gen(function* () {
      const { makeTitle: _none, ...titles } = notingTitles();
      let tried = 0;
      const fixture = warmAdapterFixture(undefined, undefined, {
        nameConversation: (naming) =>
          Effect.suspend(() => {
            tried += 1;
            return tried === 1
              ? Effect.fail({ _tag: "ConversationNotNamed" as const, message: "Not now." })
              : titles.nameConversation(naming);
          }),
      });
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* client.RenameSession({ sessionId, title: "Mine" });
      yield* client.DescribeHost();
      const whileItsStreamHoldsIt = tried;
      yield* Queue.offer(fixture.control, "ends");
      yield* untilSeen(client, () => tried === 1);
      yield* untilDoneOnTheClock(client, () => titles.names.length === 1);

      assert.strictEqual(whileItsStreamHoldsIt, 0);
      assert.strictEqual(tried, 2);
      assert.deepStrictEqual(
        titles.names.map(({ name }) => name),
        ["Mine"],
      );
    }),
  );
});

const sessionIn = Effect.fnUntraced(function* (client: HostClient, folder: string) {
  const project = yield* client.ProjectForFolder({ folder });
  return (yield* client.StartSession({ projectId: project.id })).id;
});

/** Asks the Host until something outside this process is there, which can take a while. */
const untilThere = Effect.fnUntraced(function* (client: HostClient, there: () => boolean) {
  for (let asked = 0; !there(); asked += 1) {
    if (asked === 100_000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

/** As `untilEnded`, of the one Turn there is, whose Snapshots a real `git` takes. */
const untilTheTurnEnded = (client: HostClient, dataFolder: string) =>
  untilThere(client, () => typeof allRows(dataFolder, "turns")[0]?.["end_reason"] === "string");

describe("a Data Folder saved before every kind of work was owed", () => {
  it.effect("owes the second Snapshot of a Turn that a stop cut, which its next start takes", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const before = coreMigrations.filter(({ id }) => id < 24);
      yield* Effect.scoped(hostAt(warmAdapterFixture(), dataFolder, before));
      const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
      inDatabase(dataFolder, (db) => {
        db.exec("INSERT INTO projects (id, folder) VALUES ('p', '/Users/someone/code/app')");
        db.prepare("INSERT INTO sessions (id, project_id, changed_at) VALUES (?, 'p', 1)").run(
          sessionId,
        );
        const [cut, whole] = [
          { before: noSnapshot, after: null },
          { before: noSnapshot, after: noSnapshot },
        ];
        db.prepare(
          "INSERT INTO harness_conversations (id, session_id, harness) VALUES ('c', ?, 'warm')",
        ).run(sessionId);
        const turn = db.prepare(
          `INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at,
             end_reason, snapshots) VALUES (?, ?, 'c', 0, 1, 'hostStopped', ?)`,
        );
        turn.run("cut", sessionId, JSON.stringify(cut));
        turn.run("whole", sessionId, JSON.stringify(whole));
      });

      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      yield* untilSeen(client, () => owedIn(dataFolder).length === 0);
      const { turns } = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        turns.map(({ id, snapshots }) => [
          String(id),
          snapshots?.after?._tag === "NoSnapshot" ? snapshots.after.reason : null,
        ]),
        [
          ["cut", "notARepository"],
          ["whole", "failed"],
        ],
      );
    }),
  );
});

describe("a second Snapshot still owed of a Turn that the Host's start hides", () => {
  it.effect.each([
    ["given up, and only looked for since", "standingSnapshot", { turn: "a-turn" }, 0],
    [
      "at its last try, and not given up yet",
      "secondSnapshot",
      { turn: "a-turn", captured: null },
      5,
    ],
  ] as const)("leaves the list with no question to Git: %s", ([, kind, piece, tries]) =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { folder } = yield* repositoryWithAGitThatHangs("nothing");
      const beforeTurnsWereHidden = coreMigrations.filter(({ id }) => id < 25);
      yield* Effect.scoped(hostAt(warmAdapterFixture(), dataFolder, beforeTurnsWereHidden));
      const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
      const message = newMessageId();
      const insert = (table: string, row: Record<string, string | number>) =>
        inDatabase(dataFolder, (db) => {
          const columns = Object.keys(row);
          db.prepare(
            `INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => "?").join()})`,
          ).run(...Object.values(row));
        });
      const ofIt = { session_id: sessionId };
      insert("projects", { id: "p", folder });
      insert("sessions", { id: sessionId, project_id: "p", changed_at: 1 });
      insert("harness_conversations", { ...ofIt, id: "c", harness: "warm" });
      insert("turns", {
        ...ofIt,
        id: "a-turn",
        harness_conversation_id: "c",
        started_at: 0,
        ended_at: 1,
        end_reason: "hostStopped",
        snapshots: JSON.stringify({
          before: { _tag: "SnapshotTaken", commit: "0".repeat(40) },
          after: null,
        }),
      });
      insert("session_items", {
        ...ofIt,
        id: message,
        kind: "UserMessage",
        turn_id: "a-turn",
        position: 0,
        closing: "cancelled",
        content: JSON.stringify({
          _tag: "UserMessage",
          text: "Hello.",
          sentBy: "window",
          images: [],
        }),
      });
      insert("message_hand_overs", { ...ofIt, item_id: message, place: 1, picks: "{}", plan: 0 });
      insert("owed_work", { ...ofIt, kind, piece: JSON.stringify(piece), tries });
      const git = yield* gitThatFailsToLook(0);
      yield* withSearchPath(git.searchPath);

      const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      yield* untilThere(client, () => owedIn(dataFolder).length === 0);
      const { queue, turns } = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(turns, []);
      assert.deepStrictEqual(
        queue.messages.map(({ text }) => text),
        ["Hello."],
      );
      assert.deepStrictEqual(git.calls(), []);
    }),
  );
});

/** A Host killed as Git had published a Turn's second Snapshot at its `last` try, and before it knew. */
const killedAsItPublished = Effect.fnUntraced(function* (last: number) {
  const dataFolder = yield* throwawayDataFolder;
  const repository = yield* repositoryWithAGitThatStopsItsHost(
    `update-ref --no-deref refs/"*"/after`,
    { last, fails: false },
  );
  const folder = join(repository.folder, "app");
  mkdirSync(folder);
  const host = yield* killableHost(dataFolder, "theStreamAsked", repository);
  const { client, kill } = host;
  yield* repository.stopsAtTheLast(host.processId);
  const sessionId = yield* sessionIn(client, folder);
  yield* send(client, sessionId, worksOn);
  yield* untilThere(client, () => repository.refsWithCommits().length === 1);
  writeFileSync(join(folder, "b.txt"), "two\n");
  yield* send(client, sessionId, "And this.");
  yield* repository.untilTheHostStands;
  yield* kill;
  const [left, published] = [firstOwedIn(dataFolder), repository.refsWithCommits()];
  return { dataFolder, folder, left, published, repository, sessionId };
});

/** The ref of the second Snapshot that the Turn holds, with its commit, as `refsWithCommits` lists it. */
const publishedRefLine = (
  sessionId: SessionId,
  turn: WholeSession["turns"][number] | undefined,
) => {
  const after = turn?.snapshots?.after;
  return after?._tag === "SnapshotTaken"
    ? `refs/dm-bench/snapshots/${sessionId}/${turn?.id}/after ${after.commit}`
    : assert.fail("The Turn holds no second Snapshot.");
};

/** A `git` that cannot tell of a second Snapshot's ref the first `failures` times it is asked. */
const gitThatFailsToLook = Effect.fnUntraced(function* (failures: number) {
  const git = yield* standInGit((wrapper) =>
    [
      `echo "$*" >> "${wrapper}/calls"`,
      `case " $* " in *" rev-parse --verify --quiet refs/"*"/after^{commit} "*)`,
      `  echo >> "${wrapper}/looks"`,
      `  if [ "$(wc -l < "${wrapper}/looks")" -le ${failures} ]; then`,
      `    echo "fatal: cannot read the ref" >&2; exit 128`,
      `  fi;;`,
      `esac`,
    ].join("\n"),
  );
  return {
    ...git,
    calls: () => {
      const file = join(git.wrapper, "calls");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    },
  };
});

describe("a Host killed", { timeout: 30_000 }, () => {
  it.effect("while it makes a Session's title makes it at its next start", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill, untilTitleAsked } = yield* killableHost(dataFolder, "theTitles");
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilTitleAsked;
      yield* untilEnded(client, sessionId, 1);
      yield* kill;
      const left = [titleIn(dataFolder, sessionId), owedIn(dataFolder)];

      const titles = notingTitles();
      const next = warmAdapterFixture(undefined, undefined, titles);
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      yield* untilSeen(again, () => owedIn(dataFolder).length === 0);

      assert.deepStrictEqual(left, ["Hello.", ["makeTitle"]]);
      assert.deepStrictEqual(titles.asked, ["Hello."]);
      assert.strictEqual(titleIn(dataFolder, sessionId), "Made title");
      assert.deepStrictEqual(
        titles.names.map(({ name }) => name),
        ["Made title"],
      );
    }),
  );

  it.effect("while it makes the title of a Session renamed since makes none", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill, untilTitleAsked } = yield* killableHost(dataFolder, "theTitles");
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilTitleAsked;
      yield* client.RenameSession({ sessionId, title: "Mine" });
      yield* kill;

      const titles = notingTitles();
      const next = warmAdapterFixture(undefined, undefined, titles);
      const { client: again } = yield* hostOfItsOwn(next, dataFolder);
      yield* untilSeen(again, () => owedIn(dataFolder).length === 0);

      assert.deepStrictEqual(titles.asked, []);
      assert.strictEqual(titleIn(dataFolder, sessionId), "Mine");
    }),
  );

  it.effect(
    "with a title on its way to a stream writes it at its next start into the conversation's file, once, by the name last given",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, holdTheListOf, kill } = yield* killableHost(dataFolder, "theTitles");
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* holdTheListOf(sessionId);
        yield* client.RenameSession({ sessionId, title: "First" });
        yield* client.RenameSession({ sessionId, title: "Last" });
        yield* kill;
        const left = owedIn(dataFolder).filter((kind) => kind === "nameOnStream");

        const { makeTitle: _none, ...titles } = notingTitles();
        const next = warmAdapterFixture(undefined, undefined, { ...titles, namesOnStream: true });
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        yield* untilSeen(again, () => owedIn(dataFolder).length === 0);
        yield* TestClock.adjust("1 minute");
        yield* send(again, sessionId, "Next.");
        yield* untilEnded(again, sessionId, 2);

        assert.lengthOf(left, 2);
        assert.deepStrictEqual(
          titles.names.map(({ conversationId, name }) => [conversationId, name]),
          [[conversation, "Last"]],
        );
        assert.notInclude(next.seen.inputs, "NameConversation");
      }),
  );

  for (const [when, standsStill, title] of [
    ["after a rename while the Session's stream ends", "theStreamAsItEnds", "Mine"],
    ["after its stream refused a title and before that ended", "nothingAndNamesAreRefused", "Mine"],
  ] as const) {
    it.effect(`${when} writes the title into the conversation's file at its next start, once`, () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill } = yield* killableHost(dataFolder, standsStill);
        const sessionId = yield* newSession(client);
        if (standsStill === "theStreamAsItEnds") {
          yield* send(client, sessionId, worksOn);
          yield* untilTurns(client, sessionId, 1);
          yield* untilThere(client, () => owedIn(dataFolder).length === 0);
          yield* client.StopTurn({ sessionId });
        } else {
          yield* send(client, sessionId, "Hello.");
        }
        yield* untilThere(
          client,
          () =>
            allRows(dataFolder, "turns")[0]?.["end_reason"] !== null &&
            allRows(dataFolder, "harness_conversations")[0]?.["conversation_id"] !== undefined &&
            owedIn(dataFolder).length === 0,
        );
        // What a Turn that was stopped before its end leaves unsaid.
        inDatabase(dataFolder, (db) =>
          db.prepare("UPDATE harness_conversations SET conversation_id = ?").run(conversation),
        );
        yield* client.RenameSession({ sessionId, title });
        yield* untilThere(client, () => owedIn(dataFolder)[0] === "nameIntoFile");
        yield* kill;
        const left = owedIn(dataFolder);

        const { titles, fixture: next } = namingOnItsStream();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        yield* untilSeen(again, () => owedIn(dataFolder).length === 0);
        yield* TestClock.adjust("1 minute");
        yield* send(again, sessionId, "Next.");
        yield* untilEnded(again, sessionId, 2);

        assert.deepStrictEqual(left, ["nameIntoFile"]);
        assert.deepStrictEqual(
          titles.names.map(({ conversationId, name }) => [conversationId, name]),
          [[conversation, title]],
        );
        assert.notInclude(next.seen.inputs, "NameConversation");
      }),
    );
  }

  it.effect(
    "between the save of an answer and its delivery holds the answer of the closed request, and its next start hands it to nothing",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, holdTheListOf, kill, untilTheListStandsStill } =
          yield* killableHost(dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInItsTurn);
        yield* untilOpen(client, sessionId, turnRequestId);
        yield* holdTheListOf(sessionId);
        const answer = {
          requestId: newRequestId(),
          sessionId,
          itemId: turnRequestId,
          answer: new Deny({ words: "Not that file." }),
        };
        yield* client.AnswerRequest(answer);
        yield* untilTheListStandsStill;
        yield* kill;
        const left = owedIn(dataFolder);

        const next = warmAdapterFixture();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        const whole = yield* wholeOf(again, sessionId);
        const repeated = yield* Effect.exit(again.AnswerRequest(answer));
        yield* TestClock.adjust("1 minute");
        yield* send(again, sessionId, "Next.");
        yield* untilEnded(again, sessionId, 2);

        assert.deepStrictEqual(left, ["standsStill", "answerRequest"]);
        assert.deepStrictEqual(answerIn(whole, turnRequestId), answeredWith(answer.answer));
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
        assert.isTrue(Exit.isSuccess(repeated));
        assert.strictEqual(handedAnswers(next), 0);
        assert.deepStrictEqual(owedIn(dataFolder), []);
      }),
  );

  it.effect(
    "after it saved a Stop of a Turn and before it acted stops nothing at its next start, and the Turn ends as cut off",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, holdTheListOf, kill, untilTheListStandsStill } =
          yield* killableHost(dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 1);
        yield* holdTheListOf(sessionId);
        const stop = { requestId: newRequestId(), sessionId };
        yield* client.StopTurn(stop);
        yield* untilTheListStandsStill;
        yield* kill;
        const left = owedIn(dataFolder);
        const receipts = allRows(dataFolder, "receipts").filter(
          (row) => row["request_id"] === stop.requestId,
        );

        const next = warmAdapterFixture();
        const { client: again } = yield* hostOfItsOwn(next, dataFolder);
        const whole = yield* wholeOf(again, sessionId);
        yield* send(again, sessionId, worksOn);
        yield* untilSeen(again, () => next.starts.length === 1);
        yield* again.StopTurn(stop);
        yield* TestClock.adjust("1 minute");
        yield* again.DescribeHost();
        const later = yield* wholeOf(again, sessionId);

        assert.deepStrictEqual(left, ["standsStill", "stopTurn"]);
        assert.deepStrictEqual(
          receipts.map((row) => row["turn_id"]),
          [whole.turns[0]?.id],
        );
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
        assert.lengthOf(
          later.turns.filter(({ end }) => end === null),
          1,
        );
        assert.deepStrictEqual(next.seen.inputs, []);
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
    it.effect(
      `after it saved a Stop of ${which} and before it acted stops none at its next start`,
      () =>
        Effect.gen(function* () {
          const dataFolder = yield* throwawayDataFolder;
          const { client, holdTheListOf, kill, untilTheListStandsStill } =
            yield* killableHost(dataFolder);
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, startsATask);
          yield* untilEnded(client, sessionId, 1);
          yield* holdTheListOf(sessionId);
          yield* stop(client, sessionId);
          yield* untilTheListStandsStill;
          yield* kill;
          const left = owedIn(dataFolder);
          const saved = allRows(dataFolder, "owed_work").at(-1)?.["piece"];

          const next = warmAdapterFixture();
          const { client: again } = yield* hostOfItsOwn(next, dataFolder);
          const whole = yield* wholeOf(again, sessionId);
          yield* send(again, sessionId, startsATask);
          yield* untilEnded(again, sessionId, 2);
          yield* TestClock.adjust("1 minute");
          yield* again.DescribeHost();

          assert.deepStrictEqual(left, ["standsStill", "stopTasks"]);
          assert.deepStrictEqual(JSON.parse(String(saved)), {
            tasks: [{ task: taskId, turn: whole.turns[0]?.id }],
          });
          assert.strictEqual(whole.items.find(({ id }) => id === taskId)?.closing, "cancelled");
          assert.deepStrictEqual(next.seen.inputs, []);
          assert.deepStrictEqual(owedIn(dataFolder), []);
        }),
    );
  }

  it.effect(
    "while it captures the second Snapshot of a Turn that has ended captures it at its next start",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const repository = yield* repositoryWithAGitThatHangs("commit-tree");
        const { client, kill } = yield* killableHost(dataFolder, "theStreamAsked", repository);
        const sessionId = yield* sessionIn(client, repository.folder);
        yield* send(client, sessionId, worksOn);
        yield* untilThere(client, () => repository.refs().length === 1);
        yield* repository.hangFromNowOn;
        writeFileSync(join(repository.folder, "b.txt"), "two\n");
        yield* send(client, sessionId, "And this.");
        yield* untilThere(client, repository.hangs);
        const before = yield* untilEnded(client, sessionId, 1);
        yield* kill;
        yield* repository.endTheHangingGit;
        const left = owedIn(dataFolder);

        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        yield* untilThere(again, () => owedIn(dataFolder).length === 0);
        const whole = yield* wholeOf(again, sessionId);

        assert.isNull(before.turns[0]?.snapshots?.after);
        assert.deepStrictEqual(left, ["secondSnapshot"]);
        assert.deepStrictEqual(endsOf(whole), ["completed"]);
        assert.strictEqual(whole.turns[0]?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(
          whole.turns[0]?.changes?.files.map(({ path }) => path),
          ["b.txt"],
        );
        assert.lengthOf(repository.refs(), 2);
      }),
  );

  it.effect(
    "right after Git failed to list a second Snapshot's changes for the fifth time saves that Snapshot without its list at its next start",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const repository = yield* repositoryWithAGitThatStopsItsHost("diff-tree", {
          last: 5,
          fails: true,
        });
        const host = yield* killableHost(dataFolder, "theStreamAsked", repository);
        const { client, kill } = host;
        yield* repository.stopsAtTheLast(host.processId);
        const sessionId = yield* sessionIn(client, repository.folder);
        yield* send(client, sessionId, worksOn);
        yield* untilThere(client, () => repository.refsWithCommits().length === 1);
        writeFileSync(join(repository.folder, "b.txt"), "two\n");
        yield* send(client, sessionId, "And this.");
        yield* repository.untilTheHostStands;
        yield* kill;
        const [left, captured] = [firstOwedIn(dataFolder), repository.refsWithCommits()];
        writeFileSync(join(repository.folder, "later.txt"), "three\n");

        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        yield* untilThere(again, () => owedIn(dataFolder).length === 0);
        const whole = yield* wholeOf(again, sessionId);
        const turn = whole.turns[0];

        assert.deepStrictEqual([left?.["kind"], left?.["tries"]], ["secondSnapshot", 5]);
        assert.include(captured, publishedRefLine(sessionId, turn));
        assert.isNull(turn?.changes);
        assert.deepStrictEqual(repository.refsWithCommits(), captured);
      }),
  );

  for (const [when, last, isRemoved, changed] of [
    ["at its first try, and lists what the Turn changed", 1, false, ["b.txt"]],
    ["at its fifth try, and gives up on the list alone", 5, false, null],
    [
      "at its first try, also where the Session's folder is gone from its repository since",
      1,
      true,
      ["b.txt"],
    ],
    [
      "at its fifth try, also where the Session's folder is gone from its repository since",
      5,
      true,
      null,
    ],
  ] as const) {
    it.effect(
      `right after Git published a second Snapshot, before the Host kept that, saves that one at its next start and no later state of the folder: ${when}`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, folder, left, published, repository, sessionId } =
            yield* killedAsItPublished(last);
          if (isRemoved) {
            rmSync(folder, { recursive: true });
          } else {
            writeFileSync(join(folder, "later.txt"), "three\n");
          }

          const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
          yield* untilThere(again, () => owedIn(dataFolder).length === 0);
          const [turn] = (yield* wholeOf(again, sessionId)).turns;
          const opening = again.ChangesOfTurn({ sessionId, turnId: turn!.id });

          assert.deepStrictEqual([left?.["kind"], left?.["tries"]], ["secondSnapshot", last]);
          assert.deepStrictEqual(JSON.parse(String(left?.["piece"])), {
            turn: turn?.id,
            captured: null,
          });
          assert.lengthOf(published, 2);
          assert.include(published, publishedRefLine(sessionId, turn));
          assert.deepStrictEqual(repository.refsWithCommits(), published);
          assert.deepStrictEqual<ReadonlyArray<string> | null>(
            turn?.changes?.files.map(({ path }) => path) ?? null,
            changed,
          );
          if (changed === null) {
            const refused = yield* Effect.flip(opening);
            assert.deepStrictEqual(
              [refused._tag, "turnId" in refused ? refused.turnId : null],
              ["ChangesUnavailable", turn?.id],
            );
          } else {
            assert.deepStrictEqual(
              (yield* opening).files.map(({ hunks, path }) => [
                path,
                hunks.flatMap(({ lines }) => lines.map(({ sign, text }) => `${sign}${text}`)),
              ]),
              [["b.txt", ["+two"]]],
            );
          }
        }),
    );
  }

  for (const [what, failures, looks] of [
    ["saves it once Git tells of it, though a first look failed", 1, 2],
    ["saves none once five looks failed", 5, 5],
  ] as const) {
    it.effect(
      `right after Git published a second Snapshot at the fifth try only looks for that at its next start, and ${what}`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, folder, published, repository, sessionId } =
            yield* killedAsItPublished(5);
          writeFileSync(join(folder, "later.txt"), "three\n");
          const git = yield* gitThatFailsToLook(failures);

          const { client: again } = yield* killableHost(dataFolder, "theStreamAsked", git);
          yield* untilThere(again, () => owedIn(dataFolder).length === 0);
          const [turn] = (yield* wholeOf(again, sessionId)).turns;

          if (looks > failures) {
            assert.include(published, publishedRefLine(sessionId, turn));
          } else {
            assert.deepStrictEqual(turn?.snapshots?.after, new NoSnapshot({ reason: "failed" }));
          }
          assert.isNull(turn?.changes);
          assert.lengthOf(git.calls(), looks);
          assert.isTrue(git.calls().every((call) => call.includes("rev-parse")));
          assert.deepStrictEqual(repository.refsWithCommits(), published);
        }),
    );
  }

  for (const [which, closedFor, callsMeanwhile] of [
    ["the folder above the repository", (repository: string) => dirname(repository), 0],
    ["the repository's own folder", (repository: string) => repository, 0],
    ["the repository's `.git`", (repository: string) => join(repository, ".git"), 1],
  ] as const) {
    it.effect(
      `right after Git published a second Snapshot at the fifth try, whose folder is gone since, saves that one once it may enter ${which} again`,
      () =>
        Effect.gen(function* () {
          // Root enters a folder whatever its mode
          // (https://man7.org/linux/man-pages/man7/capabilities.7.html).
          assert.notStrictEqual(process.getuid?.(), 0, "This test needs a user other than root.");
          const { dataFolder, folder, published, repository, sessionId } =
            yield* killedAsItPublished(5);
          rmSync(folder, { recursive: true });
          const git = yield* gitThatFailsToLook(0);
          yield* withSearchPath(git.searchPath);
          const closed = closedFor(repository.folder);

          const { again, meanwhile } = yield* Effect.gen(function* () {
            chmodSync(closed, 0o000);
            const { client } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
            yield* untilThere(client, () => {
              const owed = firstOwedIn(dataFolder);
              return owed === undefined || owed["available_at"] !== null;
            });
            const [turn] = (yield* wholeOf(client, sessionId)).turns;
            const owed = firstOwedIn(dataFolder);
            return {
              again: client,
              meanwhile: {
                owed: [owed?.["kind"], owed?.["tries"]],
                after: turn?.snapshots?.after,
                calls: git.calls().length,
              },
            };
          }).pipe(Effect.ensuring(Effect.sync(() => chmodSync(closed, 0o755))));
          yield* untilDoneOnTheClock(again, () => firstOwedIn(dataFolder)?.["tries"] !== 1);
          yield* untilThere(again, () => owedIn(dataFolder).length === 0);
          const [turn] = (yield* wholeOf(again, sessionId)).turns;

          assert.deepStrictEqual(meanwhile, {
            owed: ["standingSnapshot", 1],
            after: null,
            calls: callsMeanwhile,
          });
          assert.include(published, publishedRefLine(sessionId, turn));
          assert.isNull(turn?.changes);
          assert.lengthOf(git.calls(), callsMeanwhile + 1);
          assert.isTrue(git.calls().every((call) => call.includes("rev-parse --verify --quiet")));
          assert.deepStrictEqual(repository.refsWithCommits(), published);
        }),
    );
  }

  it.effect(
    "in the middle of removing a deleted Session with Queued Messages leaves none of them, and its next start removes their stored files but one that another Session's names",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const repository = yield* repositoryWithAGitThatHangs("for-each-ref");
        const { client, kill, url } = yield* killableHost(dataFolder, "theStreamAsked", repository);
        const images = hostImagesOf({ url, access });
        const [own, shared] = yield* TestClock.withLive(
          Effect.all([images.store(png), images.store(png)]),
        );
        const working = Effect.fnUntraced(function* () {
          const id = yield* sessionIn(client, repository.folder);
          yield* send(client, id, worksOn);
          yield* untilTurns(client, id, 1);
          return id;
        });
        const queue = (sessionId: SessionId, ...ids: ReadonlyArray<string>) =>
          client.SendMessage({
            sessionId,
            itemId: newMessageId(),
            text: "Next.",
            images: ids,
            queue: true,
          });
        const [sessionId, other] = [yield* working(), yield* working()];
        yield* queue(sessionId, own.id);
        yield* queue(sessionId, shared.id);
        yield* queue(other, shared.id);
        yield* untilThere(client, () => owedIn(dataFolder).length === 0);
        yield* repository.hangFromNowOn;

        yield* client.DeleteSession({ sessionId });
        yield* untilThere(client, repository.hangs);
        yield* kill;
        yield* repository.endTheHangingGit;
        const files = () => new Set(readdirSync(join(dataFolder, filesFolderName)));
        const queuedOf = () =>
          allRows(dataFolder, "queued_messages").map((row) => row["session_id"]);
        const left = { owed: owedIn(dataFolder), queuedOf: queuedOf(), files: files() };

        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        yield* untilThere(again, () => owedIn(dataFolder).length === 0);
        const whole = yield* wholeOf(again, other);

        assert.include(left.owed, "removeLeftovers");
        assert.deepStrictEqual(left.queuedOf, [other]);
        assert.deepStrictEqual(left.files, new Set([own.id, shared.id]));
        assert.deepStrictEqual(files(), new Set([shared.id]));
        assert.deepStrictEqual(
          allRows(dataFolder, "stored_files").map((row) => row["id"]),
          [shared.id],
        );
        assert.deepStrictEqual(queuedOf(), [other]);
        assert.lengthOf(whole.queue.messages, 1);
        assert.isEmpty(repository.refs().filter((ref) => ref?.includes(sessionId)));
      }),
  );

  it.effect(
    "in the middle of removing a deleted Session removes the rest at its next start: its Snapshots and its stored files, with its records gone since the delete",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const repository = yield* repositoryWithAGitThatHangs("for-each-ref");
        const { client, kill, url } = yield* killableHost(dataFolder, "theStreamAsked", repository);
        const sessionId = yield* sessionIn(client, repository.folder);
        const image = yield* TestClock.withLive(hostImagesOf({ url, access }).store(png));
        yield* client.SendMessage({
          sessionId,
          itemId: newMessageId(),
          text: "Look.",
          images: [image.id],
        });
        yield* untilTheTurnEnded(client, dataFolder);
        yield* untilThere(client, () => owedIn(dataFolder).length === 0);
        yield* repository.hangFromNowOn;

        yield* client.DeleteSession({ sessionId });
        yield* untilThere(client, repository.hangs);
        yield* kill;
        yield* repository.endTheHangingGit;
        const files = () => readdirSync(join(dataFolder, filesFolderName));
        const ofTheSession = ["session_items", "turns", "receipts", "message_hand_overs"].map(
          (table) =>
            allRows(dataFolder, table).filter((row) => row["session_id"] === sessionId).length,
        );
        const left = {
          sessions: allRows(dataFolder, "sessions").length,
          ofTheSession,
          owed: owedIn(dataFolder),
          refs: repository.refs().length,
          files: files().length,
        };

        const { client: again } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const opened = yield* Effect.exit(wholeOf(again, sessionId));
        yield* untilThere(again, () => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(left, {
          sessions: 0,
          ofTheSession: [0, 0, 0, 0],
          owed: ["removeLeftovers"],
          refs: 2,
          files: 1,
        });
        assert.strictEqual(refusalOf(opened), "SessionNotFound");
        assert.deepStrictEqual(repository.refs(), []);
        assert.deepStrictEqual(files(), []);
        assert.deepStrictEqual(allRows(dataFolder, "stored_files"), []);
      }),
  );
});

describe("what a deleted Session left", { timeout: 30_000 }, () => {
  it.effect(
    "is removed also where its Harness Adapter took a message, never asked for the next input and did not end in time",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { folder, refs } = yield* repositoryWithAGitThatHangs("nothing");
        const fixture = warmAdapterFixture();
        const { client, host } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* sessionIn(client, folder);
        const image = yield* TestClock.withLive(hostImagesOf({ url: host.url, access }).store(png));
        yield* client.SendMessage({
          sessionId,
          itemId: newMessageId(),
          text: "Look.",
          images: [image.id],
        });
        yield* untilTheTurnEnded(client, dataFolder);
        yield* untilThere(client, () => owedIn(dataFolder).length === 0);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilThere(client, () => fixture.seen.inputs.length === 1);
        const before = { owed: owedIn(dataFolder), refs: refs().length };

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDoneOnTheClock(client, () => deleting.pollUnsafe() !== undefined);
        const streamsThen = fixture.seen.open;
        yield* untilThere(client, () => owedIn(dataFolder).length === 0);

        assert.deepStrictEqual(before, { owed: ["handOver"], refs: 3 });
        assert.strictEqual(streamsThen, 1);
        assert.deepStrictEqual(refs(), []);
        assert.deepStrictEqual(readdirSync(join(dataFolder, filesFolderName)), []);
        yield* fixture.openTheGate;
      }),
  );

  it.effect("is removed at a second try where the first failed", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, host } = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const sessionId = yield* newSession(client);
      const image = yield* TestClock.withLive(hostImagesOf({ url: host.url, access }).store(png));
      yield* client.SendMessage({
        sessionId,
        itemId: newMessageId(),
        text: "Look.",
        images: [image.id],
      });
      yield* untilEnded(client, sessionId, 1);
      yield* untilSeen(client, () => owedIn(dataFolder).length === 0);
      const files = join(dataFolder, filesFolderName);
      chmodSync(files, 0o500);
      const failed = yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* client.DeleteSession({ sessionId });
          yield* untilThere(
            client,
            () => typeof firstOwedIn(dataFolder)?.["available_at"] === "number",
          );
          return firstOwedIn(dataFolder);
        }),
        Effect.sync(() => chmodSync(files, 0o755)),
      );
      const filesThen = readdirSync(files).length;
      yield* untilDoneOnTheClock(client, () => owedIn(dataFolder).length === 0);

      assert.deepStrictEqual([failed?.["kind"], failed?.["tries"]], ["removeLeftovers", 1]);
      assert.strictEqual(filesThen, 1);
      assert.deepStrictEqual(readdirSync(files), []);
    }),
  );
});

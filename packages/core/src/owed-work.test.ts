import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Exit, Queue, Schema } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import type { ConversationNaming } from "./harness-contract.ts";
import { coreMigrations, owedWorkKind } from "./host.ts";
import { Allow, Deny } from "./shapes.ts";
import type { RequestAnswer, SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";
import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  refusalOf,
} from "./test-support/client-requests.ts";
import { killableHost } from "./test-support/host-process.ts";
import { servedRequests, until } from "./test-support/served-requests.ts";
import {
  access,
  asksInItsTurn,
  asksInTheBackground,
  conversation,
  endsOf,
  hostOfItsOwn,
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
});

/** The Host's requests, served on the stand-in below the Core whose stream stays open. */
const servedOn = Effect.fnUntraced(function* (fixture: WarmAdapterFixture) {
  const dataFolder = yield* throwawayDataFolder;
  return { dataFolder, ...(yield* servedRequests(fixture.module, dataFolder)) };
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
      assert.deepStrictEqual(owedMeanwhile, ["handOver"]);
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
});

/** A repository of a commit, and a `git` first on `searchPath` that hangs at `at` once told to. */
const repositoryWithAGitThatHangs = Effect.fnUntraced(function* (at: string) {
  const folder = realpathSync(yield* throwawayDataFolder);
  const wrapper = realpathSync(yield* throwawayDataFolder);
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8", timeout: 10_000 });
  git("init", "--quiet");
  writeFileSync(join(folder, "a.txt"), "one\n");
  git("add", ".");
  const [name, email] = ["user.name=Someone", "user.email=someone@example.com"];
  git("-c", name, "-c", email, "commit", "--quiet", "--no-verify", "-m", "First");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8", timeout: 10_000 }).trim();
  const [told, pid] = [join(wrapper, "hang"), join(wrapper, "pid")];
  writeFileSync(
    join(wrapper, "git"),
    `#!/bin/sh
case " $* " in *" ${at} "*)
  if [ -e "${told}" ]; then echo $$ > "${pid}.part"; mv "${pid}.part" "${pid}"; exec sleep 600; fi;;
esac
exec "${realGit}" "$@"
`,
  );
  chmodSync(join(wrapper, "git"), 0o755);
  return {
    folder,
    refs: () =>
      git("for-each-ref", "--format=%(refname)", "refs/dm-bench/")
        .split("\n")
        .filter((ref) => ref !== ""),
    searchPath: `${wrapper}:${process.env["PATH"] ?? ""}`,
    hangFromNowOn: Effect.sync(() => writeFileSync(told, "")),
    hangs: () => existsSync(pid),
    // The killed Host leaves it running.
    endTheHangingGit: Effect.sync(() => process.kill(Number(readFileSync(pid, "utf8")))),
  };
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

describe("a Data Folder saved before every kind of work was owed", () => {
  it.effect("owes the second Snapshot of a Turn that a stop cut, which its next start takes", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const before = coreMigrations.filter(({ id }) => id < 23);
      const first = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder, before);
      const sessionId = yield* newSession(first.client);
      yield* first.stopHost;
      inDatabase(dataFolder, (db) => {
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

          const next = warmAdapterFixture();
          const { client: again } = yield* hostOfItsOwn(next, dataFolder);
          const whole = yield* wholeOf(again, sessionId);
          yield* send(again, sessionId, startsATask);
          yield* untilEnded(again, sessionId, 2);
          yield* TestClock.adjust("1 minute");
          yield* again.DescribeHost();

          assert.deepStrictEqual(left, ["standsStill", "stopTasks"]);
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
        const { client, kill } = yield* killableHost(
          dataFolder,
          "theStreamAsked",
          repository.searchPath,
        );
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
    "in the middle of removing a deleted Session removes the rest at its next start: its Snapshots and its stored files, with its records gone since the delete",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const repository = yield* repositoryWithAGitThatHangs("for-each-ref");
        const { client, kill, url } = yield* killableHost(
          dataFolder,
          "theStreamAsked",
          repository.searchPath,
        );
        const sessionId = yield* sessionIn(client, repository.folder);
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        const image = yield* TestClock.withLive(hostImagesOf({ url, access }).store(png));
        yield* client.SendMessage({
          sessionId,
          itemId: newMessageId(),
          text: "Look.",
          images: [image.id],
        });
        yield* untilEnded(client, sessionId, 1);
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

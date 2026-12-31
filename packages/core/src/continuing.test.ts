/**
 * What the Host's start has a Harness go on with (#108): the Turns that its last run was cut in, by a
 * clean stop or by a kill of its process, and what of DM Bench's own message is tried again.
 */
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, TurnStart } from "./harness-contract.ts";
import { ConversationGone, HarnessMissing, NotSignedIn, UsageLimit } from "./shapes.ts";
import type { SessionId, WholeSession } from "./shapes.ts";
import {
  askedIn,
  continuationsOwed,
  endsWithContinuations,
  goingOn,
  goOn,
  goOnWithoutTheTasks,
  isOwed,
} from "./test-support/continuations.ts";
import { inDatabase, knownOf } from "./test-support/client-requests.ts";
import { killableHost } from "./test-support/host-process.ts";
import { adapterWith, queue, textsIn, waitingIn } from "./test-support/queues.ts";
import {
  betweenTwoTries,
  changeSetting,
  expectedContinuationStartLimit,
  failedFor,
  hostNow,
  isConfirmed,
  killedWhileATurnRuns,
  leaveRunning,
  leftAlone,
  quitWhileATurnRuns,
  settledByTheTest,
  severalKilled,
  waitingAtAGate,
} from "./test-support/cut-turns.ts";
import {
  asksInItsTurn,
  backgroundTask,
  breaksUnread,
  connect,
  conversation,
  dropped,
  ended,
  givenUpRequest,
  itsWords,
  neverReadAnywhere,
  newSession,
  send,
  startsATask,
  taken,
  takenInSilence,
  throwawayDataFolder,
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

describe("a Turn that DM Bench's stop cut", { timeout: 60_000 }, () => {
  for (const [how, cut] of [
    ["a kill of the Host", killedWhileATurnRuns],
    ["the Host's clean stop", quitWhileATurnRuns],
  ] as const) {
    it.effect(
      `goes on once after ${how}, in a new Turn on a new stream that resumes the conversation at its end, handed DM Bench's message alone`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, sessionId } = yield* cut();
          const fixture = warmAdapterFixture();
          const going = goingOn(fixture, (start) => start.message.text);
          const { client, stopHost } = yield* hostNow(going, dataFolder);
          const whole = yield* untilEnded(client, sessionId, 3);
          yield* TestClock.adjust("10 minutes");
          yield* stopHost;
          const again = goingOn(warmAdapterFixture(), worksOn);
          const { client: later } = yield* hostNow(again, dataFolder);
          yield* TestClock.adjust("10 minutes");
          const afterwards = yield* wholeOf(later, sessionId);

          assert.deepStrictEqual(
            going.asked.map(({ message, resume }) => ({ text: message.text, resume })),
            [{ text: goOn, resume: { conversationId: conversation, resumeAt: null } }],
          );
          assert.deepStrictEqual(
            fixture.starts.map(({ message }) => message.text),
            [goOn],
          );
          assert.deepStrictEqual(fixture.seen.startTurns, []);
          assert.deepStrictEqual(endsWithContinuations(whole), [
            "completed",
            "hostStopped",
            "goes on: completed",
          ]);
          assert.strictEqual(whole.turns[2]?.conversation.id, whole.turns[1]?.conversation.id);
          assert.deepStrictEqual(textsIn(whole), ["Hello.", worksOn]);
          assert.deepStrictEqual(again.asked, []);
          assert.deepStrictEqual(afterwards.turns, whole.turns);
          assert.isFalse(isOwed(dataFolder, sessionId));
        }),
    );
  }

  it.effect("goes on too where the Harness had begun it by itself", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const fixture = warmAdapterFixture();
      const { client, stopHost } = yield* hostNow(fixture, dataFolder);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* Queue.offer(fixture.control, "startsATurn");
      yield* untilTurns(client, sessionId, 2);
      yield* stopHost;

      const { client: back } = yield* hostNow(warmAdapterFixture(), dataFolder);
      const whole = yield* untilEnded(back, sessionId, 3);

      assert.isNotNull(whole.turns[1]?.harnessStarted);
      assert.deepStrictEqual(endsWithContinuations(whole), [
        "completed",
        "hostStopped",
        "goes on: completed",
      ]);
    }),
  );
});

describe("the message DM Bench hands the Harness to go on", { timeout: 60_000 }, () => {
  it.effect(
    "names the ended Background Tasks where some were cut with the Turn, at each of the seven tries",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill } = yield* killableHost(dataFolder, "theClock");
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 2);
        const running = yield* send(client, sessionId, worksOn);
        yield* untilSeen(client, isConfirmed(dataFolder, running));
        yield* kill;

        const going = goingOn(warmAdapterFixture(), breaksUnread);
        const { client: back } = yield* hostNow(going, dataFolder);
        yield* untilDoneOnTheClock(back, () => going.asked.length === 7, "1 second");
        const whole = yield* untilEnded(back, sessionId, 6);

        assert.notStrictEqual(goOnWithoutTheTasks, goOn);
        assert.deepStrictEqual(
          going.asked.map(({ message }) => message.text),
          Array.from({ length: 7 }, () => goOnWithoutTheTasks),
        );
        assert.deepStrictEqual(
          askedIn(whole),
          Array.from({ length: 3 }, () => goOnWithoutTheTasks),
        );
      }),
  );

  it.effect("names those that the Harness gave up at the Host's clean stop", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const dataFolder = yield* throwawayDataFolder;
      const { client, stopHost } = yield* hostNow(
        givingUpAtTheStop(fixture, [backgroundTask("interrupted")]),
        dataFolder,
      );
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, startsATask);
      yield* untilEnded(client, sessionId, 2);
      const running = yield* send(client, sessionId, worksOn);
      yield* untilSeen(client, isConfirmed(dataFolder, running));
      yield* stopHost;

      const going = goingOn(warmAdapterFixture(), worksOn);
      const { client: back } = yield* hostNow(going, dataFolder);
      yield* untilSeen(back, () => going.asked.length === 1);

      assert.deepStrictEqual(
        going.asked.map(({ message }) => message.text),
        [goOnWithoutTheTasks],
      );
    }),
  );

  it.effect(
    "is a Session Item that is not the user's: it makes no title, and its Turn has its Snapshots, its end, its changes and its mark",
    () =>
      Effect.gen(function* () {
        const folder = yield* throwawayDataFolder;
        const git = (...args: ReadonlyArray<string>) =>
          execFileSync("git", ["-C", folder, ...args], { timeout: 10_000 });
        git("init", "-q");
        const dataFolder = yield* throwawayDataFolder;
        const { client, kill } = yield* killableHost(dataFolder, "theClock");
        const project = yield* client.ProjectForFolder({ folder });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        const running = yield* send(client, sessionId, worksOn);
        yield* untilSeen(client, isConfirmed(dataFolder, running));
        yield* kill;
        inDatabase(dataFolder, (db) => db.exec("UPDATE sessions SET title = NULL"));

        const going = goingOn(warmAdapterFixture(), (start) => {
          writeFileSync(join(folder, "made.txt"), "made\n");
          return start.message.text;
        });
        const { client: back } = yield* hostNow(going, dataFolder);
        const whole = yield* untilWhole(
          back,
          sessionId,
          ({ turns }) => turns.length === 3 && turns[2]?.changes !== null,
        );
        const list = yield* Stream.runHead(back.OpenList());
        const changed = yield* Stream.runHead(back.OpenChangedTurns({ sessionId }));

        const goesOn = whole.turns[2];
        const items = whole.items.filter(({ turnId }) => turnId === goesOn?.id);
        assert.deepStrictEqual(
          items.map(({ closing, content }) => [content._tag, closing]),
          [
            ["ContinuationMessage", "completed"],
            ["AnswerText", "completed"],
          ],
        );
        assert.deepStrictEqual(
          [goesOn?.snapshots?.before._tag, goesOn?.snapshots?.after?._tag],
          ["SnapshotTaken", "SnapshotTaken"],
        );
        assert.deepStrictEqual(
          goesOn?.changes?.files.map(({ path }) => path),
          ["made.txt"],
        );
        const row =
          list._tag === "Some" && list.value._tag === "WholeList"
            ? list.value.projects.flatMap(({ sessions }) => sessions)[0]
            : undefined;
        assert.deepStrictEqual(
          [row?.title, row?.state, row?.turnEnd?.turn, row?.turnEnd?.reason],
          [null, "idle", goesOn?.id, "completed"],
        );
        assert.deepStrictEqual(
          changed._tag === "Some" ? changed.value.turns.map(({ opening }) => opening._tag) : [],
          ["OpenedByContinuation"],
        );
      }),
  );
});

/** The stand-in, whose Harness gives up what the reports say as the stop of its Turn is handed over. */
const givingUpAtTheStop = (
  fixture: WarmAdapterFixture,
  givenUp: ReadonlyArray<HarnessReport>,
): ReturnType<typeof adapterWith> => {
  const { runTurn } = fixture.module.harnessAdapter();
  return adapterWith(fixture, {
    runTurn: (start, inputs) => {
      const { reports, takesTurn } = runTurn(start, inputs);
      return {
        takesTurn,
        reports: Stream.flatMap(reports, (report) =>
          Stream.fromIterable(
            report._tag === "TurnEnded" && report.reason === "interrupted"
              ? [...givenUp, report]
              : [report],
          ),
        ),
      };
    },
  });
};

describe("a cut Turn does not go on", { timeout: 60_000 }, () => {
  it.effect("where the user had asked to stop it", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      fixture.holdTheStop();
      const dataFolder = yield* throwawayDataFolder;
      const { client, stopHost } = yield* hostNow(fixture, dataFolder);
      const sessionId = yield* leaveRunning(client, dataFolder);
      yield* client.StopTurn({ sessionId });
      yield* stopHost;

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped"],
      });
    }),
  );

  it.effect("where a Harness Request of it was open at a kill of the Host", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns(asksInItsTurn);

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped"],
      });
    }),
  );

  it.effect("where the Harness gave its open request up at the Host's clean stop", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { dataFolder, sessionId } = yield* quitWhileATurnRuns(
        asksInItsTurn,
        givingUpAtTheStop(fixture, [givenUpRequest]),
      );

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped"],
      });
    }),
  );

  it.effect("where it is not its Session's newest", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder, "theClock");
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, "And again.");
      yield* untilEnded(client, sessionId, 2);
      yield* kill;
      inDatabase(dataFolder, (db) =>
        db.exec(`UPDATE turns SET end_reason = NULL, ended_at = NULL
                 WHERE rowid = (SELECT MIN(rowid) FROM turns)`),
      );

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["hostStopped", "completed"],
      });
    }),
  );

  it.effect("where its first message was not confirmed", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder, "theClock");
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      const inDoubt = yield* send(client, sessionId, takenInSilence);
      yield* untilSeen(client, () => knownOf(dataFolder, inDoubt) === "possibly handed over");
      yield* kill;

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped"],
      });
    }),
  );

  it.effect("while the setting is off, nor once it is on again after that start", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      inDatabase(dataFolder, (db) => db.exec("UPDATE bench_settings SET continue_cut_turns = 0"));
      const whileOff = yield* leftAlone(dataFolder, sessionId);
      const { client, stopHost } = yield* hostNow(warmAdapterFixture(), dataFolder);
      yield* changeSetting(client, true);
      yield* stopHost;

      assert.deepStrictEqual(
        [whileOff, yield* leftAlone(dataFolder, sessionId)],
        [
          { asked: 0, ends: ["completed", "hostStopped"] },
          { asked: 0, ends: ["completed", "hostStopped"] },
        ],
      );
    }),
  );

  it.effect("where the setting is switched off before it started", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const going = goingOn(warmAdapterFixture(), breaksUnread);
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilDoneOnTheClock(client, () => going.asked.length === 5);
      yield* untilEnded(client, sessionId, 3);
      yield* changeSetting(client, false);
      yield* TestClock.adjust("1 hour");
      yield* wholeOf(client, sessionId);

      assert.lengthOf(going.asked, 5);
      assert.isFalse(isOwed(dataFolder, sessionId));
    }),
  );
});

describe(
  "a message of the user's before DM Bench's own was handed over",
  { timeout: 60_000 },
  () => {
    it.effect("takes its place: it starts its Turn, and nothing of the other is shown", () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { fixture, going, open } = waitingAtAGate();
        const { client } = yield* hostNow(going, dataFolder);
        yield* client.DescribeHost();
        const before = yield* wholeOf(client, sessionId);
        const owedBefore = isOwed(dataFolder, sessionId);
        yield* send(client, sessionId, "Something else.");
        const owedAfter = isOwed(dataFolder, sessionId);
        yield* open;
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("10 minutes");
        const later = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(endsWithContinuations(before), ["completed", "hostStopped"]);
        assert.deepStrictEqual([owedBefore, owedAfter], [true, false]);
        assert.deepStrictEqual(going.asked, []);
        assert.deepStrictEqual(
          fixture.starts.map(({ message }) => message.text),
          ["Something else."],
        );
        assert.deepStrictEqual(endsWithContinuations(whole), [
          "completed",
          "hostStopped",
          "completed",
        ]);
        assert.deepStrictEqual(textsIn(whole), ["Hello.", worksOn, "Something else."]);
        assert.deepStrictEqual(later.turns, whole.turns);
      }),
    );

    it.effect("takes its place between two of its tries, whose Turn then ends", () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
        yield* send(client, sessionId, "Something else.");
        const whole = yield* untilEnded(client, sessionId, 4);
        yield* TestClock.adjust("10 minutes");
        yield* wholeOf(client, sessionId);

        assert.lengthOf(asked, 1);
        assert.deepStrictEqual(endsWithContinuations(whole), [
          "completed",
          "hostStopped",
          "goes on: interrupted",
          "completed",
        ]);
        assert.isFalse(isOwed(dataFolder, sessionId));
      }),
    );

    it.effect(
      "is not needed to end it for good between two of its tries: the user's Stop does",
      () =>
        Effect.gen(function* () {
          const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
          const { asked, client } = yield* betweenTwoTries(dataFolder, sessionId);
          yield* client.StopTurn({ sessionId });
          const whole = yield* untilEnded(client, sessionId, 3);
          yield* TestClock.adjust("10 minutes");
          const later = yield* wholeOf(client, sessionId);

          assert.lengthOf(asked, 1);
          assert.deepStrictEqual(endsWithContinuations(whole), [
            "completed",
            "hostStopped",
            "goes on: interrupted",
          ]);
          assert.deepStrictEqual(later.turns, whole.turns);
          assert.isFalse(isOwed(dataFolder, sessionId));
        }),
    );

    it.effect("drops it for good, also where a crash returns the user's message to the queue", () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { client, kill } = yield* killableHost(dataFolder, "whatComesBeforeAStream");
        assert.isTrue(isOwed(dataFolder, sessionId));
        const sent = yield* send(client, sessionId, "Something else.");
        assert.strictEqual(knownOf(dataFolder, sent), "never handed over");
        yield* kill;

        const alone = yield* leftAlone(dataFolder, sessionId);
        const { client: back } = yield* hostNow(warmAdapterFixture(), dataFolder);

        assert.deepStrictEqual(alone, { asked: 0, ends: ["completed", "hostStopped"] });
        assert.deepStrictEqual(waitingIn(yield* wholeOf(back, sessionId)), {
          held: true,
          texts: ["Something else."],
        });
      }),
    );

    it.effect("goes into the Turn once DM Bench's own was handed over", () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const fixture = warmAdapterFixture();
        const { client } = yield* hostNow(goingOn(fixture, worksOn), dataFolder);
        yield* untilTurns(client, sessionId, 3);
        yield* send(client, sessionId, "And this.");
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
        assert.deepStrictEqual(endsWithContinuations(whole), [
          "completed",
          "hostStopped",
          "goes on: completed",
        ]);
      }),
    );
  },
);

describe("a continuation that is cut again", { timeout: 120_000 }, () => {
  const cutAgain = Effect.fnUntraced(function* (
    dataFolder: string,
    sessionId: SessionId,
    turns: number,
    how: "kill" | "quit",
  ) {
    const confirmed = (whole: WholeSession) =>
      whole.turns.length === turns &&
      whole.items.some(
        ({ closing, content, turnId }) =>
          content._tag === "ContinuationMessage" &&
          closing === "completed" &&
          turnId === whole.turns.at(-1)?.id,
      );
    if (how === "kill") {
      const { client, kill } = yield* killableHost(dataFolder, "theContinuation");
      yield* untilWhole(client, sessionId, confirmed);
      yield* kill;
    } else {
      const going = goingOn(warmAdapterFixture(), worksOn);
      const { client, stopHost } = yield* hostNow(going, dataFolder);
      yield* untilWhole(client, sessionId, confirmed);
      yield* stopHost;
    }
  });

  it.effect(
    "by crashes goes on three times in a row and not a fourth, until a message of the user's",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        for (const turns of [3, 4, 5]) {
          yield* cutAgain(dataFolder, sessionId, turns, "kill");
        }
        const alone = yield* leftAlone(dataFolder, sessionId);
        const { client, stopHost } = yield* hostNow(warmAdapterFixture(), dataFolder);
        const next = yield* send(client, sessionId, worksOn);
        yield* untilSeen(client, isConfirmed(dataFolder, next));
        yield* stopHost;
        yield* cutAgain(dataFolder, sessionId, 7, "kill");
        yield* cutAgain(dataFolder, sessionId, 8, "kill");

        assert.deepStrictEqual(alone, {
          asked: 0,
          ends: [
            "completed",
            "hostStopped",
            "goes on: hostStopped",
            "goes on: hostStopped",
            "goes on: hostStopped",
          ],
        });
      }),
  );

  it.effect("by a clean stop between crashes is not counted", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const cuts = ["kill", "quit", "kill", "quit", "kill"] as const;
      for (const [at, how] of cuts.entries()) {
        yield* cutAgain(dataFolder, sessionId, at + 3, how);
      }

      const { asked, ends } = yield* leftAlone(dataFolder, sessionId);

      assert.strictEqual(asked, 0);
      assert.lengthOf(ends, 7);
    }),
  );

  it.effect("is counted anew once one of them completed", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      yield* cutAgain(dataFolder, sessionId, 3, "kill");
      yield* cutAgain(dataFolder, sessionId, 4, "kill");
      const { client, stopHost } = yield* hostNow(warmAdapterFixture(), dataFolder);
      yield* untilEnded(client, sessionId, 5);
      const next = yield* send(client, sessionId, worksOn);
      yield* untilSeen(client, isConfirmed(dataFolder, next));
      yield* stopHost;
      for (const turns of [7, 8, 9]) {
        yield* cutAgain(dataFolder, sessionId, turns, "kill");
      }

      const { asked, ends } = yield* leftAlone(dataFolder, sessionId);

      assert.strictEqual(asked, 0);
      assert.lengthOf(ends, 9);
    }),
  );
});

describe("a continuation whose start fails", { timeout: 60_000 }, () => {
  for (const [how, as] of [
    ["ends its stream", breaksUnread],
    ["ends its stream and tells no end", neverReadAnywhere],
    ["drops the message and goes on", dropped],
  ] as const) {
    it.effect(
      `is tried five times, then after 60 s and after 180 s, and no more, where the Harness ${how}`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
          const going = goingOn(warmAdapterFixture(), as);
          const { client } = yield* hostNow(going, dataFolder);
          const triesAfter = Effect.fnUntraced(function* (time: `${number} seconds`) {
            yield* TestClock.adjust(time);
            yield* wholeOf(client, sessionId);
            yield* client.DescribeHost();
            return going.asked.length;
          });
          yield* untilDoneOnTheClock(client, () => going.asked.length === 5);
          const atFirst = yield* untilEnded(client, sessionId, 3);
          const tries = [yield* triesAfter("59 seconds")];
          yield* untilDoneOnTheClock(client, () => going.asked.length === 6);
          yield* untilEnded(client, sessionId, 4);
          tries.push(yield* triesAfter("179 seconds"));
          yield* untilDoneOnTheClock(client, () => going.asked.length === 7);
          const whole = yield* untilEnded(client, sessionId, 5);
          tries.push(yield* triesAfter("3600 seconds"));

          assert.deepStrictEqual(tries, [5, 6, 7]);
          assert.deepStrictEqual(askedIn(atFirst), [goOn]);
          assert.deepStrictEqual(endsWithContinuations(whole), [
            "completed",
            "hostStopped",
            "goes on: failed",
            "goes on: failed",
            "goes on: failed",
          ]);
          assert.deepStrictEqual(
            whole.turns.slice(2).map(({ end }) => end?.message),
            Array.from({ length: 3 }, () => (as === neverReadAnywhere ? null : itsWords)),
          );
          assert.isFalse(isOwed(dataFolder, sessionId));
        }),
    );
  }

  it.effect("keeps its tries and its wait over a restart", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const before = goingOn(warmAdapterFixture(), breaksUnread);
      const { client, stopHost } = yield* hostNow(before, dataFolder);
      yield* untilDoneOnTheClock(client, () => before.asked.length === 5);
      yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("20 seconds");
      yield* stopHost;

      const after = goingOn(warmAdapterFixture(), worksOn);
      const { client: back } = yield* hostNow(after, dataFolder);
      yield* TestClock.adjust("30 seconds");
      yield* wholeOf(back, sessionId);
      const early = after.asked.length;
      yield* untilDoneOnTheClock(back, () => after.asked.length === 1);
      yield* untilTurns(back, sessionId, 4);

      assert.strictEqual(early, 0);
    }),
  );

  it.effect(
    "goes on in a new Turn where the Host stops between two tries, and shows no other",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const { stopHost } = yield* betweenTwoTries(dataFolder, sessionId);
        yield* stopHost;

        const { client: back } = yield* hostNow(warmAdapterFixture(), dataFolder);
        yield* untilDoneOnTheClock(back, () => !isOwed(dataFolder, sessionId));
        const whole = yield* untilEnded(back, sessionId, 3);

        assert.deepStrictEqual(askedIn(whole), [goOn]);
        assert.deepStrictEqual(endsWithContinuations(whole), [
          "completed",
          "hostStopped",
          "goes on: completed",
        ]);
        assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
      }),
  );

  it.effect("goes on with the Turn that failed at first, once the Harness reads the message", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const going: ReturnType<typeof goingOn> = goingOn(warmAdapterFixture(), ({ message }) =>
        going.asked.length < 3 ? breaksUnread : message.text,
      );
      const { client } = yield* hostNow(going, dataFolder);
      yield* untilDoneOnTheClock(client, () => going.asked.length === 3);
      const whole = yield* untilEnded(client, sessionId, 3);
      yield* TestClock.adjust("1 hour");
      yield* wholeOf(client, sessionId);

      assert.lengthOf(going.asked, 3);
      assert.deepStrictEqual(askedIn(whole), [goOn]);
      assert.deepStrictEqual(endsWithContinuations(whole), [
        "completed",
        "hostStopped",
        "goes on: completed",
      ]);
    }),
  );

  for (const stopReason of [
    new UsageLimit({ resetsAt: DateTime.makeUnsafe(1_800_000_000_000) }),
    new NotSignedIn(),
    new HarnessMissing(),
    new ConversationGone(),
  ]) {
    it.effect(`is not tried again for ${stopReason._tag}`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const going = goingOn(warmAdapterFixture(), failedFor(stopReason));
        const { client } = yield* hostNow(going, dataFolder);
        yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 hour");
        const whole = yield* wholeOf(client, sessionId);

        assert.lengthOf(going.asked, 1);
        assert.deepStrictEqual(whole.turns[2]?.end?.stopReason, stopReason);
        assert.isFalse(isOwed(dataFolder, sessionId));
      }),
    );
  }

  it.effect("is never handed over again where the Host stops before the Harness read it", () =>
    Effect.gen(function* () {
      const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
      const { client, stopHost } = yield* hostNow(
        goingOn(warmAdapterFixture(), takenInSilence),
        dataFolder,
      );
      yield* untilTurns(client, sessionId, 3);
      yield* stopHost;

      assert.deepStrictEqual(yield* leftAlone(dataFolder, sessionId), {
        asked: 0,
        ends: ["completed", "hostStopped", "goes on: hostStopped"],
      });
    }),
  );

  for (const [how, reports] of [
    ["fails once it was read", ({ id }: TurnStart["message"]) => [taken(id), ended("failed")]],
    ["fails with no word of the message", () => [ended("failed")]],
    ["ends its stream with no word at all", () => []],
  ] as const) {
    it.effect(`is never handed over again where the Harness ${how}`, () =>
      Effect.gen(function* () {
        const { dataFolder, sessionId } = yield* killedWhileATurnRuns();
        const going = goingOn(warmAdapterFixture(), ({ message }) => reports(message));
        const { client, stopHost } = yield* hostNow(going, dataFolder);
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 hour");
        yield* wholeOf(client, sessionId);
        yield* stopHost;

        assert.lengthOf(going.asked, 1);
        assert.strictEqual(whole.turns[2]?.end?.reason, "failed");
        assert.strictEqual((yield* leftAlone(dataFolder, sessionId)).asked, 0);
      }),
    );
  }
});

const triesOf = (dataFolder: string, sessionId: SessionId) =>
  continuationsOwed(dataFolder, sessionId)[0]?.tries;

describe("the continuations of several Sessions", { timeout: 60_000 }, () => {
  it.effect(
    "start six at once at most, the one cut first at first, and another once one was handed over or failed",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessions } = yield* severalKilled(8);
        // Cut in another order than they were started and are listed in.
        const cutInOrder = [...sessions.slice(3), ...sessions.slice(0, 3)];
        inDatabase(dataFolder, (db) => {
          for (const [at, id] of cutInOrder.entries()) {
            db.prepare("UPDATE sessions SET changed_at = ? WHERE id = ?").run(
              4_000_000_000_000 + at,
              id,
            );
          }
        });
        const { asked, module, settle, startedIn } = settledByTheTest(dataFolder);
        const { client: back } = yield* hostNow({ module }, dataFolder);
        yield* untilSeen(back, () => asked.length === expectedContinuationStartLimit);
        yield* TestClock.adjust("10 seconds");
        yield* back.DescribeHost();
        const first = startedIn();
        yield* settle(0, "read");
        yield* untilSeen(back, () => asked.length === expectedContinuationStartLimit + 1);
        yield* TestClock.adjust("10 seconds");
        yield* back.DescribeHost();
        const afterOne = asked.length;
        yield* settle(1, "failed");
        yield* untilSeen(
          back,
          () => asked.length === Math.min(8, expectedContinuationStartLimit + 2),
        );

        assert.sameMembers(first, cutInOrder.slice(0, expectedContinuationStartLimit));
        assert.strictEqual(afterOne, expectedContinuationStartLimit + 1);
        assert.deepStrictEqual(
          startedIn().slice(expectedContinuationStartLimit),
          cutInOrder.slice(expectedContinuationStartLimit, expectedContinuationStartLimit + 2),
        );
      }),
  );

  const waitingBehindAFullPool = Effect.fnUntraced(function* () {
    const { dataFolder, sessions } = yield* severalKilled(expectedContinuationStartLimit + 2);
    const [waiting = assert.fail("None waits."), last = assert.fail("None is last.")] =
      sessions.slice(expectedContinuationStartLimit);
    const { asked, module, settle, startedIn } = settledByTheTest(dataFolder);
    const { client } = yield* hostNow({ module }, dataFolder);
    yield* untilSeen(client, () => asked.length === expectedContinuationStartLimit);
    assert.deepStrictEqual(
      [waiting, last].map((id) => triesOf(dataFolder, id)),
      [0, 0],
    );
    const [first = assert.fail("None started.")] = asked;
    const freeOnePlace = Effect.andThen(
      settle(0, "read"),
      untilSeen(client, isConfirmed(dataFolder, first)),
    );
    return { asked, client, dataFolder, freeOnePlace, last, sessions, startedIn, waiting };
  });

  for (const [how, withdraw] of [
    ["the user's Stop", (client, sessionId) => client.StopTurn({ sessionId })],
    ["a delete of its Session", (client, sessionId) => client.DeleteSession({ sessionId })],
  ] satisfies ReadonlyArray<
    readonly [string, (client: HostClient, sessionId: SessionId) => Effect.Effect<void, unknown>]
  >) {
    it.effect(`leave the one place that is free next to the one behind one ended by ${how}`, () =>
      Effect.gen(function* () {
        const { asked, client, dataFolder, freeOnePlace, last, sessions, startedIn, waiting } =
          yield* waitingBehindAFullPool();
        yield* withdraw(client, waiting);
        yield* untilSeen(client, () => !isOwed(dataFolder, waiting));
        const before = asked.length;
        yield* freeOnePlace;
        yield* untilSeen(client, () => asked.length === expectedContinuationStartLimit + 1);
        const started = startedIn();
        yield* TestClock.adjust("10 minutes");
        yield* client.DescribeHost();

        assert.strictEqual(before, expectedContinuationStartLimit);
        assert.sameMembers(
          started.slice(0, expectedContinuationStartLimit),
          sessions.slice(0, expectedContinuationStartLimit),
        );
        assert.strictEqual(started[expectedContinuationStartLimit], last);
        assert.lengthOf(asked, expectedContinuationStartLimit + 1);
      }),
    );
  }

  it.effect(
    "start in no place that is free once the setting was switched off while they waited, also where it is on again",
    () =>
      Effect.gen(function* () {
        const { asked, client, dataFolder, freeOnePlace, last, waiting } =
          yield* waitingBehindAFullPool();
        yield* changeSetting(client, false);
        const owed = [waiting, last].map((id) => isOwed(dataFolder, id));
        yield* changeSetting(client, true);
        yield* freeOnePlace;
        yield* TestClock.adjust("10 minutes");
        yield* client.DescribeHost();

        assert.deepStrictEqual(owed, [false, false]);
        assert.lengthOf(asked, expectedContinuationStartLimit);
      }),
  );

  it.effect(
    "go ahead past Harnesses that took the message and tell nothing for 30 s, each of which is left as it is and asked no second time",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessions } = yield* severalKilled(expectedContinuationStartLimit + 1);
        const going: ReturnType<typeof goingOn> = goingOn(warmAdapterFixture(), () =>
          going.asked.length > expectedContinuationStartLimit ? worksOn : takenInSilence,
        );
        const { client } = yield* hostNow(going, dataFolder);
        yield* untilSeen(client, () => going.asked.length === expectedContinuationStartLimit);
        yield* TestClock.adjust("29 seconds");
        yield* client.DescribeHost();
        const early = going.asked.length;
        yield* untilDoneOnTheClock(
          client,
          () => going.asked.length === expectedContinuationStartLimit + 1,
        );
        yield* TestClock.adjust("1 hour");
        const wholes = yield* Effect.forEach(sessions, (sessionId) => wholeOf(client, sessionId));

        assert.strictEqual(early, expectedContinuationStartLimit);
        assert.lengthOf(going.asked, expectedContinuationStartLimit + 1);
        assert.strictEqual(
          new Set(going.asked.map(({ message }) => message.id)).size,
          expectedContinuationStartLimit + 1,
        );
        for (const whole of wholes) {
          assert.deepStrictEqual(endsWithContinuations(whole), [
            "completed",
            "hostStopped",
            "goes on: null",
          ]);
        }
      }),
  );

  it.effect(
    "all go on, each once, after a clean stop of the Host while some start and another waits for a place",
    () =>
      Effect.gen(function* () {
        const { dataFolder, sessions } = yield* severalKilled(expectedContinuationStartLimit + 1);
        const { came, going } = waitingAtAGate();
        const { client, stopHost } = yield* hostNow(going, dataFolder);
        yield* untilSeen(client, () => came() === expectedContinuationStartLimit);
        yield* stopHost;
        const triesAtTheStop = sessions.map((id) => triesOf(dataFolder, id));
        const later = goingOn(warmAdapterFixture(), ({ message }) => message.text);
        const { client: back } = yield* hostNow(later, dataFolder);
        const wholes = yield* Effect.forEach(sessions, (sessionId) =>
          untilEnded(back, sessionId, 3),
        );

        assert.deepStrictEqual(going.asked, []);
        assert.deepStrictEqual(triesAtTheStop, [...sessions.slice(1).map(() => 1), 0]);
        assert.lengthOf(later.asked, expectedContinuationStartLimit + 1);
        for (const whole of wholes) {
          assert.deepStrictEqual(endsWithContinuations(whole), [
            "completed",
            "hostStopped",
            "goes on: completed",
          ]);
        }
      }),
  );
});

describe("a held queue", { timeout: 60_000 }, () => {
  it.effect("stays held as the Turn before it goes on and completes", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, kill } = yield* killableHost(dataFolder, "theClock");
      const sessionId = yield* leaveRunning(client, dataFolder);
      yield* queue(client, sessionId, "Queued.");
      yield* kill;

      const fixture = warmAdapterFixture();
      const { client: back } = yield* hostNow(fixture, dataFolder);
      const whole = yield* untilEnded(back, sessionId, 3);
      yield* TestClock.adjust("10 minutes");
      const later = yield* wholeOf(back, sessionId);

      assert.deepStrictEqual(endsWithContinuations(whole), [
        "completed",
        "hostStopped",
        "goes on: completed",
      ]);
      assert.deepStrictEqual(waitingIn(later), { held: true, texts: ["Queued."] });
      assert.deepStrictEqual(fixture.seen.startTurns, []);
    }),
  );

  // T3 Code and Orca go on too, with the message that came back waiting in its queue (#108).
  it.effect(
    "holds a message sent into the cut Turn that was never handed over, as the Turn goes on",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { client, holdTheListOf, kill } = yield* killableHost(dataFolder, "theClock");
        const sessionId = yield* leaveRunning(client, dataFolder);
        yield* holdTheListOf(sessionId);
        const followUp = yield* send(client, sessionId, "And this.");
        assert.strictEqual(knownOf(dataFolder, followUp), "never handed over");
        yield* kill;

        const fixture = warmAdapterFixture();
        const going = goingOn(fixture, ({ message }) => message.text);
        const { client: back } = yield* hostNow(going, dataFolder);
        const whole = yield* untilEnded(back, sessionId, 3);
        yield* TestClock.adjust("10 minutes");
        const later = yield* wholeOf(back, sessionId);

        assert.lengthOf(going.asked, 1);
        assert.deepStrictEqual(endsWithContinuations(whole), [
          "completed",
          "hostStopped",
          "goes on: completed",
        ]);
        assert.deepStrictEqual(waitingIn(later), { held: true, texts: ["And this."] });
        assert.deepStrictEqual(textsIn(later), ["Hello.", worksOn]);
        assert.deepStrictEqual([fixture.seen.startTurns, fixture.seen.sentInto], [[], []]);
      }),
  );
});

describe("the setting for going on with cut Turns", () => {
  it.effect("is on at first, is told to every Client and outlasts the Host", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { client, host, stopHost } = yield* hostNow(warmAdapterFixture(), dataFolder);
      const other = yield* connect(host);
      const told = yield* Queue.unbounded<boolean>();
      yield* other.OpenBenchSettings().pipe(
        Stream.runForEach(({ continueCutTurns }) => Queue.offer(told, continueCutTurns)),
        Effect.forkScoped,
      );
      const atFirst = yield* Queue.take(told);
      yield* changeSetting(client, false);
      const changed = yield* Queue.take(told);
      yield* stopHost;
      const { client: later } = yield* hostNow(warmAdapterFixture(), dataFolder);
      const kept = yield* Effect.map(Stream.runHead(later.OpenBenchSettings()), Option.getOrThrow);

      assert.deepStrictEqual([atFirst, changed, kept.continueCutTurns], [true, false, false]);
    }),
  );
});

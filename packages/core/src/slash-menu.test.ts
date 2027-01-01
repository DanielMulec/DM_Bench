import { assert, describe, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, Queue, Stream } from "effect";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { BenchSettingsStore } from "./bench-settings.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessAnswer, HarnessReport, TurnStart } from "./harness-contract.ts";
import { databaseFileName } from "./host.ts";
import { Sending } from "./sending.ts";
import { Settings } from "./settings.ts";
import { HarnessOption, modelOption, OptionValue, SessionId, SlashCommand } from "./shapes.ts";
import type { BenchSettingsChange, SettingsOfSession } from "./shapes.ts";
import { newMessageId } from "./test-support/client-requests.ts";
import { servicesOn, servicesUnderSending, startedSession } from "./test-support/host-services.ts";
import type { Around } from "./test-support/host-services.ts";
import { newSession, send } from "./test-support/sessions.ts";
import { until, untilEnded, untilHolds } from "./test-support/waits.ts";
import {
  connect,
  ended,
  hostOfItsOwn,
  taken,
  throwawayDataFolder,
  toMillis,
} from "./test-support/warm-streams.ts";

const folder = "/Users/someone/code/app";
const otherFolder = "/Users/someone/code/site";

const named = (...names: ReadonlyArray<string>) =>
  names.map(
    (name) =>
      new SlashCommand({
        name,
        description: `The ${name} command`,
        argumentHint: "",
        otherNames: [],
        origin: "user",
      }),
  );

const answerOf = (model: string, ...names: ReadonlyArray<string>): HarnessAnswer => ({
  slashCommands: named(...names),
  declare: () => ({
    options: [
      new HarnessOption({
        id: modelOption,
        name: null,
        values: [new OptionValue({ id: model, name: model })],
      }),
    ],
    unsupportedModes: [],
  }),
});

const askedHarness = () => {
  const asked: Array<string> = [];
  const streams: Array<Queue.Queue<HarnessReport>> = [];
  const seen = { interrupted: 0, running: 0, mostAtOnce: 0 };
  const answers = {
    next: Effect.succeed<HarnessAnswer | null>(answerOf("small", "first")),
    untilItsProcessIsGone: Effect.void,
  };
  const adapter = {
    name: "A Harness that is asked",
    capabilities: [],
    installCommand: "install it",
    signInCommand: "sign it in",
    conversationRetentionSetting: "keepFor",
    permissionModes: ["askForApproval"] as const,
    plan: false,
    askDeclarations: (workingFolder: string) =>
      Effect.suspend(() => {
        asked.push(workingFolder);
        seen.running += 1;
        seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.running);
        return answers.next.pipe(
          Effect.onInterrupt(() =>
            Effect.suspend(() => {
              seen.interrupted += 1;
              return answers.untilItsProcessIsGone;
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              seen.running -= 1;
            }),
          ),
        );
      }),
    runTurn: (start: TurnStart) => ({
      reports: Stream.unwrap(
        Effect.gen(function* () {
          const reports = yield* Queue.unbounded<HarnessReport>();
          streams.push(reports);
          return Stream.concat(
            Stream.make(taken(start.message.id), ended("completed")),
            Stream.fromQueue(reports),
          );
        }),
      ),
      takesTurn: () => Effect.succeed(true),
    }),
  };
  const lastStream = () => streams.at(-1) ?? assert.fail("No stream is open.");
  return {
    adapter,
    answers,
    asked,
    seen,
    streams,
    reports: (report: HarnessReport) => Queue.offer(lastStream(), report),
    endsItsProcess: Effect.suspend(() => Effect.asVoid(Queue.shutdown(lastStream()))),
    module: { id: "asked", harnessAdapter: () => adapter },
  };
};

const commandsIn = ({ declared }: SettingsOfSession) =>
  declared.slashCommands.map(({ name }) => name);

const modelsIn = ({ declared }: SettingsOfSession) =>
  declared.options.flatMap(({ values }) => values.map(({ id }) => id));

const following = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told: Array<SettingsOfSession> = [];
  yield* client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runForEach((settings) => Effect.sync(() => told.push(settings))),
    Effect.forkScoped,
  );
  const newest: Effect.Effect<ReadonlyArray<SettingsOfSession>> = client.DescribeHost().pipe(
    Effect.orDie,
    Effect.map(() => told.slice(-1)),
  );
  const untilLists = (...names: ReadonlyArray<string>) =>
    untilHolds({
      awaited: `the Slash Commands ${names.join(", ")}`,
      look: newest,
      holds: ([last]) => last !== undefined && commandsIn(last).join() === names.join(),
      told: (seen = []) => seen.map(commandsIn).join(),
    }).pipe(Effect.map(([last]) => last ?? assert.fail("No settings were told.")));
  return { told, untilLists };
});

const opens = (client: HostClient, sessionId: SessionId) =>
  Effect.andThen(client.TellSlashMenuOpened({ sessionId }), client.DescribeHost());

const atRest = Effect.fnUntraced(function* () {
  const harness = askedHarness();
  const { client, dataFolder, host, stopHost } = yield* Effect.gen(function* () {
    const dataFolder = yield* throwawayDataFolder;
    return { dataFolder, ...(yield* hostOfItsOwn(harness, dataFolder)) };
  });
  const sessionId = yield* newSession(client, folder);
  const settings = yield* following(client, sessionId);
  yield* settings.untilLists("first");
  return { client, dataFolder, harness, host, sessionId, settings, stopHost };
});

const minutes = (count: number, seconds = 0) =>
  toMillis(Duration.toMillis(Duration.minutes(count)) + seconds * 1000);

const untilAsked = (
  client: HostClient,
  { asked }: ReturnType<typeof askedHarness>,
  times: number,
  between: Effect.Effect<unknown, never> = client.DescribeHost().pipe(Effect.orDie),
) =>
  untilHolds({
    awaited: `${times} askings of the Harness`,
    look: Effect.sync(() => asked.length),
    holds: (count) => count >= times,
    between,
    told: (count) => `${count} askings`,
  });

const askedOfOpeningsAt = (
  client: HostClient,
  sessionId: SessionId,
  { asked }: ReturnType<typeof askedHarness>,
  seconds: ReadonlyArray<number>,
) =>
  Effect.filter(seconds, (at) =>
    Effect.gen(function* () {
      const before = asked.length;
      yield* minutes(0, at);
      yield* opens(client, sessionId);
      return asked.length > before;
    }),
  );

const savedRows = (dataFolder: string) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${String(name)}"`).all()]);
  } finally {
    db.close();
  }
};

describe("the menu of Slash Commands opened while no Harness process runs in the folder", () => {
  it.effect(
    "asks the Harness again once the Slash Commands are five minutes old and not before, takes them alone of the answer, and tells a list that differs to every Client",
    () =>
      Effect.gen(function* () {
        const { client, harness, host, sessionId, settings } = yield* atRest();
        const otherClient = yield* connect(host);
        const inAnotherSession = yield* newSession(otherClient, folder);
        const elsewhere = yield* following(otherClient, inAnotherSession);
        yield* elsewhere.untilLists("first");
        harness.answers.next = Effect.succeed(answerOf("big", "first", "second"));

        yield* minutes(4, 59.999);
        yield* opens(client, sessionId);
        const before = harness.asked.length;
        yield* minutes(5);
        yield* opens(client, sessionId);
        const here = yield* settings.untilLists("first", "second");
        const there = yield* elsewhere.untilLists("first", "second");

        assert.strictEqual(before, 1);
        assert.deepStrictEqual(harness.asked, [folder, folder]);
        assert.deepStrictEqual(
          [here, there].map((told) => modelsIn(told)),
          [["small"], ["small"]],
        );
      }),
  );

  it.effect("tells nothing when the answer equals the list, and then waits five minutes anew", () =>
    Effect.gen(function* () {
      const { client, harness, sessionId, settings } = yield* atRest();
      const toldBefore = settings.told.length;
      harness.answers.next = Effect.succeed(answerOf("big", "first"));

      yield* minutes(6);
      yield* opens(client, sessionId);
      yield* untilAsked(client, harness, 2);
      yield* minutes(10, 59);
      yield* opens(client, sessionId);
      const beforeItIsOldAgain = harness.asked.length;
      const toldAfter = settings.told.length;
      yield* minutes(11);
      harness.answers.next = Effect.succeed(answerOf("big", "second"));
      yield* opens(client, sessionId);
      const last = yield* settings.untilLists("second");

      assert.strictEqual(beforeItIsOldAgain, 2);
      assert.strictEqual(toldAfter, toldBefore);
      assert.strictEqual(settings.told.length, toldBefore + 1);
      assert.strictEqual(last.revision, (settings.told[toldBefore - 1]?.revision ?? 0) + 1);
    }),
  );

  it.effect("joins openings that overlap into one asking, also into the folder's first", () =>
    Effect.gen(function* () {
      const harness = askedHarness();
      const { client } = yield* hostOfItsOwn(harness);
      const sessionId = yield* newSession(client, folder);
      const inAnotherSession = yield* newSession(client, folder);
      const openedTogether = Effect.all(
        [opens(client, sessionId), opens(client, inAnotherSession), opens(client, sessionId)],
        { concurrency: "unbounded" },
      );
      const first = yield* Deferred.make<HarnessAnswer>();
      harness.answers.next = Deferred.await(first);

      const settings = yield* following(client, sessionId);
      yield* untilAsked(client, harness, 1);
      yield* openedTogether;
      yield* openedTogether;
      const askedAtFirst = harness.asked.length;
      yield* Deferred.succeed(first, answerOf("small", "first"));
      const declared = yield* settings.untilLists("first");
      const second = yield* Deferred.make<HarnessAnswer>();
      harness.answers.next = Deferred.await(second);
      yield* minutes(5);
      yield* openedTogether;
      yield* openedTogether;
      const askedAgain = harness.asked.length;
      yield* Deferred.succeed(second, answerOf("small", "second"));
      yield* settings.untilLists("second");

      assert.strictEqual(askedAtFirst, 1);
      assert.deepStrictEqual(modelsIn(declared), ["small"]);
      assert.strictEqual(askedAgain, 2);
    }),
  );

  it.effect(
    "takes the Slash Commands alone also where the menu opens before anything else asked, and leaves the Harness Options to the settings opened later",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        const { client } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client, folder);
        const ofTheSettings = yield* Deferred.make<HarnessAnswer>();

        yield* opens(client, sessionId);
        yield* untilAsked(client, harness, 1);
        yield* client.DescribeHost();
        harness.answers.next = Deferred.await(ofTheSettings);
        const settings = yield* following(client, sessionId);
        const ofTheMenu = yield* settings.untilLists("first");
        yield* untilAsked(client, harness, 2);
        yield* Deferred.succeed(ofTheSettings, answerOf("big", "second"));
        const ofBoth = yield* settings.untilLists("second");

        assert.deepStrictEqual(modelsIn(ofTheMenu), []);
        assert.deepStrictEqual(modelsIn(ofBoth), ["big"]);
      }),
  );

  it.effect(
    "keeps the list when the asking fails, asks at an opening 10 seconds later, after three failures in a row only five minutes later, and counts anew after an answer",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, settings } = yield* atRest();
        const opensAt = (...seconds: ReadonlyArray<number>) =>
          askedOfOpeningsAt(client, sessionId, harness, seconds);
        harness.answers.next = Effect.succeed(null);

        const atFirst = yield* opensAt(300, 309, 310, 319, 320, 330, 619, 620);
        const listed = settings.told.at(-1);
        harness.answers.next = Effect.succeed(answerOf("small", "second"));
        const answered = yield* opensAt(920);
        yield* settings.untilLists("second");
        harness.answers.next = Effect.die("The Harness Adapter broke.");
        const anew = yield* opensAt(1219, 1220, 1229, 1230, 1240, 1250, 1539, 1540);

        assert.deepStrictEqual(listed && commandsIn(listed), ["first"]);
        assert.deepStrictEqual(atFirst, [300, 310, 320, 620]);
        assert.deepStrictEqual(answered, [920]);
        assert.deepStrictEqual(anew, [1220, 1230, 1240, 1540]);
      }),
  );

  it.effect(
    "asks again after the folder's first asking failed, and then lists Slash Commands without Harness Options",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        harness.answers.next = Effect.succeed(null);
        const { client } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client, folder);
        const settings = yield* following(client, sessionId);
        yield* untilAsked(client, harness, 1);
        harness.answers.next = Effect.succeed(answerOf("small", "first"));

        yield* minutes(0, 9);
        yield* opens(client, sessionId);
        const before = harness.asked.length;
        yield* minutes(0, 10);
        yield* opens(client, sessionId);
        const last = yield* settings.untilLists("first");

        assert.strictEqual(before, 1);
        assert.deepStrictEqual(modelsIn(last), []);
      }),
  );

  it.effect("saves nothing, no Receipt either, and does nothing for an unknown Session", () =>
    Effect.gen(function* () {
      const { client, dataFolder, harness, sessionId, settings } = yield* atRest();
      const before = savedRows(dataFolder);
      harness.answers.next = Effect.succeed(answerOf("small", "second"));

      yield* minutes(5);
      yield* opens(client, SessionId.make("00000000-0000-4000-8000-000000000000"));
      const askedForNone = harness.asked.length;
      yield* opens(client, sessionId);
      yield* settings.untilLists("second");

      assert.strictEqual(askedForNone, 1);
      assert.deepStrictEqual(savedRows(dataFolder), before);
    }),
  );

  it.effect("ends the asking under way when the Host stops", () =>
    Effect.gen(function* () {
      const { client, harness, sessionId, stopHost } = yield* atRest();
      harness.answers.next = Effect.never;
      yield* minutes(5);
      yield* opens(client, sessionId);
      yield* untilAsked(client, harness, 2);

      yield* stopHost;

      assert.strictEqual(harness.seen.interrupted, 1);
    }),
  );
});

describe("the menu of Slash Commands opened beside a Harness process", () => {
  it.effect(
    "asks nothing while the process of any Session in the folder runs, asks for another folder, and once the process has ended replaces the list a Turn declared",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, settings } = yield* atRest();
        const inAnotherSession = yield* newSession(client, folder);
        const inOtherFolder = yield* newSession(client, otherFolder);
        yield* send(client, inAnotherSession, "Hello.");
        yield* untilEnded(client, inAnotherSession, 1);
        yield* harness.reports({
          _tag: "HarnessAnswered",
          answer: answerOf("of the Turn", "declared by a Turn"),
        });
        yield* settings.untilLists("declared by a Turn");
        harness.answers.next = Effect.succeed(answerOf("big", "asked"));

        yield* minutes(10);
        yield* opens(client, sessionId);
        yield* opens(client, inAnotherSession);
        const askedBesideIt = [...harness.asked];
        yield* opens(client, inOtherFolder);
        const askedForTheOther = [...harness.asked];
        yield* harness.endsItsProcess;
        yield* untilAsked(client, harness, 3, opens(client, sessionId).pipe(Effect.orDie));
        const last = yield* settings.untilLists("asked");

        assert.deepStrictEqual(askedBesideIt, [folder]);
        assert.deepStrictEqual(askedForTheOther, [folder, otherFolder]);
        assert.deepStrictEqual(modelsIn(last), ["of the Turn"]);
      }),
  );

  it.effect.each([
    ["an answer", answerOf("big", "older")],
    ["a failure", null],
  ] as const)(
    "drops %s of an asking that a process's own report overtook, and counts neither",
    ([, older]) =>
      Effect.gen(function* () {
        const { client, harness, sessionId, settings } = yield* atRest();
        const overtaken = yield* Deferred.make<HarnessAnswer | null>();
        harness.answers.next = Deferred.await(overtaken);
        yield* minutes(5);
        yield* opens(client, sessionId);
        yield* untilAsked(client, harness, 2);

        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* harness.reports({
          _tag: "SlashCommandsChanged",
          slashCommands: named("reported since"),
        });
        yield* settings.untilLists("reported since");
        const told = settings.told.length;
        yield* Deferred.succeed(overtaken, older);
        yield* harness.endsItsProcess;
        yield* minutes(9, 59);
        yield* Effect.repeat(opens(client, sessionId), { times: 20 });
        const askedBefore = harness.asked.length;
        harness.answers.next = Effect.succeed(null);
        yield* minutes(10);
        yield* untilAsked(client, harness, 3, opens(client, sessionId).pipe(Effect.orDie));
        const afterAFailure = yield* askedOfOpeningsAt(
          client,
          sessionId,
          harness,
          [600, 609, 610, 619, 620, 630],
        );

        assert.strictEqual(settings.told.length, told);
        assert.strictEqual(askedBefore, 2);
        assert.deepStrictEqual(afterAFailure, [610, 620]);
      }),
  );
});

const underSending = Effect.fnUntraced(function* () {
  const settings = yield* Settings;
  const sessionId = yield* startedSession;
  const listed = Effect.map(settings.declarations(sessionId), ({ slashCommands }) =>
    slashCommands.map(({ name }) => name),
  );
  const untilListed = (name: string) =>
    untilHolds({
      awaited: `the Slash Command ${name}`,
      look: listed,
      holds: (names) => names.join() === name,
      between: Effect.yieldNow,
    });
  return { settings, sessionId, listed, untilListed };
});

const aWhile = Effect.repeat(Effect.yieldNow, { times: 100 });

const heldOnceSaved = Effect.gen(function* () {
  const saved = yield* Deferred.make<void>();
  const goesOn = yield* Deferred.make<void>();
  const around: Around = {
    settings: (store) => ({
      ...store,
      change: (...asked) =>
        Effect.tap(store.change(...asked), () =>
          Effect.andThen(Deferred.succeed(saved, undefined), Deferred.await(goesOn)),
        ),
    }),
  };
  return { around, saved: Deferred.await(saved), goesOn: Deferred.succeed(goesOn, undefined) };
});

describe("the menu of Slash Commands opened after the login shell's environment was switched", () => {
  it.effect(
    "asks the Harness again whatever the age of the list, once for each switch, and tells every Client; after a change that leaves it as it was it does not",
    () =>
      Effect.gen(function* () {
        const { client, harness, host, sessionId, settings } = yield* atRest();
        const otherClient = yield* connect(host);
        const elsewhere = yield* following(otherClient, yield* newSession(otherClient, folder));
        yield* elsewhere.untilLists("first");
        const openedTwiceAfter = Effect.fnUntraced(function* (change: BenchSettingsChange) {
          yield* client.ChangeBenchSettings(change);
          yield* opens(client, sessionId);
          yield* settings.untilLists(...commandsNext);
          yield* elsewhere.untilLists(...commandsNext);
          yield* opens(client, sessionId);
          return harness.asked.length;
        });
        let commandsNext = ["first"];
        const answersNext = (name: string) => {
          commandsNext = [name];
          harness.answers.next = Effect.succeed(answerOf("small", name));
        };

        const unchanged = [
          yield* openedTwiceAfter({ loginShellEnvironment: true }),
          yield* openedTwiceAfter({ projectTrust: false, continueCutTurns: false }),
        ];
        answersNext("off");
        const off = yield* openedTwiceAfter({ loginShellEnvironment: false });
        const offAgain = yield* openedTwiceAfter({ loginShellEnvironment: false });
        answersNext("on");
        const on = yield* openedTwiceAfter({ loginShellEnvironment: true, continueCutTurns: true });
        answersNext("off with another");
        const offWithAnother = yield* openedTwiceAfter({
          loginShellEnvironment: false,
          continueCutTurns: false,
        });

        assert.deepStrictEqual(unchanged, [1, 1]);
        assert.deepStrictEqual([off, offAgain, on, offWithAnother], [2, 2, 3, 4]);
      }),
  );

  it.effect("asks also where whoever switched it went away as it was saved", () =>
    Effect.gen(function* () {
      const harness = askedHarness();
      const { around, goesOn, saved } = yield* heldOnceSaved;
      yield* Effect.gen(function* () {
        const sending = yield* Sending;
        const { sessionId, settings, untilListed } = yield* underSending();
        yield* settings.ensureDeclarations(folder);
        harness.answers.next = Effect.succeed(answerOf("small", "after the switch"));

        const switching = yield* Effect.forkChild(
          sending.changeBenchSettings({ loginShellEnvironment: false }),
        );
        yield* saved;
        const leaving = yield* Effect.forkChild(Fiber.interrupt(switching), {
          startImmediately: true,
        });
        yield* goesOn;
        yield* Fiber.join(leaving);
        yield* sending.slashMenuOpened(sessionId);

        yield* untilListed("after the switch");
      }).pipe(Effect.provide(servicesOn(harness.adapter, yield* throwawayDataFolder, around)));
    }),
  );

  it.effect(
    "asks once at an opening by another Client that was told of the switch before the commands were forgotten",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        const { around, goesOn, saved } = yield* heldOnceSaved;
        yield* Effect.gen(function* () {
          const sending = yield* Sending;
          const benchSettings = yield* BenchSettingsStore;
          const { sessionId, settings, untilListed } = yield* underSending();
          yield* settings.ensureDeclarations(folder);
          harness.answers.next = Effect.succeed(answerOf("small", "after the switch"));
          const otherClientTold = yield* benchSettings.open.pipe(
            Stream.filter(({ loginShellEnvironment }) => !loginShellEnvironment),
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );

          const switching = yield* Effect.forkChild(
            sending.changeBenchSettings({ loginShellEnvironment: false }),
          );
          yield* saved;
          yield* Fiber.join(otherClientTold);
          const opening = yield* Effect.forkChild(sending.slashMenuOpened(sessionId), {
            startImmediately: true,
          });
          yield* aWhile;
          yield* goesOn;
          yield* Fiber.join(switching);
          yield* Fiber.join(opening);

          yield* untilListed("after the switch");
          assert.strictEqual(harness.asked.length, 2);
        }).pipe(Effect.provide(servicesOn(harness.adapter, yield* throwawayDataFolder, around)));
      }),
  );
});

describe("the Slash Commands forgotten", () => {
  it.effect(
    "stay listed and are asked again at the next refresh whatever their age, once the refresh under way was ended and its process is gone",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        const processGone = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const { listed, settings, untilListed } = yield* underSending();
          yield* settings.ensureDeclarations(folder);
          yield* settings.refreshSlashCommands(folder);
          yield* aWhile;
          const askedWhileFresh = harness.asked.length;

          yield* settings.forgetSlashCommands;
          const whileForgotten = yield* listed;
          harness.answers.next = Effect.never;
          harness.answers.untilItsProcessIsGone = Deferred.await(processGone);
          yield* settings.refreshSlashCommands(folder);
          yield* until(() => harness.asked.length === 2);
          harness.answers.next = Effect.succeed(answerOf("small", "after the switch"));
          yield* settings.forgetSlashCommands;
          yield* settings.refreshSlashCommands(folder);
          yield* settings.forgetSlashCommands;
          yield* settings.refreshSlashCommands(folder);
          yield* until(() => harness.seen.interrupted === 1);
          yield* aWhile;
          const askedWhileItEnds = harness.asked.length;
          yield* Deferred.succeed(processGone, undefined);
          yield* untilListed("after the switch");
          yield* aWhile;

          assert.strictEqual(askedWhileFresh, 1);
          assert.deepStrictEqual(whileForgotten, ["first"]);
          assert.strictEqual(askedWhileItEnds, 2);
          assert.strictEqual(harness.asked.length, 3);
          assert.strictEqual(harness.seen.mostAtOnce, 1);
        }).pipe(Effect.provide(servicesUnderSending(harness.adapter, yield* throwawayDataFolder)));
      }),
  );

  it.effect(
    "take nothing of the folder's first asking, which goes on for its Harness Options and which the next refresh waits for",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        const first = yield* Deferred.make<HarnessAnswer>();
        const second = yield* Deferred.make<HarnessAnswer>();
        harness.answers.next = Deferred.await(first);
        yield* Effect.gen(function* () {
          const { listed, sessionId, settings, untilListed } = yield* underSending();
          const waiting = yield* Effect.forkChild(settings.ensureDeclarations(folder));
          yield* until(() => harness.asked.length === 1);
          harness.answers.next = Deferred.await(second);

          yield* settings.forgetSlashCommands;
          yield* settings.refreshSlashCommands(folder);
          yield* aWhile;
          const askedBesideTheFirst = harness.asked.length;
          yield* Deferred.succeed(first, answerOf("small", "before the switch"));
          yield* Fiber.join(waiting);
          yield* until(() => harness.asked.length === 2);
          const ofTheFirst = yield* listed;
          const { answerKept } = yield* settings.declarations(sessionId);
          yield* Deferred.succeed(second, answerOf("big", "after the switch"));
          yield* untilListed("after the switch");

          assert.strictEqual(askedBesideTheFirst, 1);
          assert.deepStrictEqual(ofTheFirst, []);
          assert.isTrue(answerKept);
          assert.strictEqual(harness.seen.interrupted, 0);
          assert.strictEqual(harness.seen.mostAtOnce, 1);
        }).pipe(Effect.provide(servicesUnderSending(harness.adapter, yield* throwawayDataFolder)));
      }),
  );

  it.effect(
    "are asked again once the folder's processes have ended, though one from before the forgetting reported them since, also after a newer one",
    () =>
      Effect.gen(function* () {
        const harness = askedHarness();
        yield* Effect.gen(function* () {
          const sending = yield* Sending;
          const { listed, sessionId, settings, untilListed } = yield* underSending();
          const inAnotherSession = yield* startedSession;
          const answered = yield* Deferred.make<void>();
          yield* Deferred.succeed(answered, undefined);
          const sendsIn = (session: SessionId) =>
            sending.send({
              sessionId: session,
              itemId: newMessageId(),
              text: "Hello.",
              sentBy: "window",
              queuedAs: null,
              answered,
            });
          yield* settings.ensureDeclarations(folder);
          yield* sendsIn(sessionId);
          yield* until(() => harness.streams.length === 1, "stream 1", listed);

          yield* settings.forgetSlashCommands;
          yield* sendsIn(inAnotherSession);
          yield* until(() => harness.streams.length === 2, "stream 2", listed);
          const [older, newer] = harness.streams;
          assert.isDefined(older);
          assert.isDefined(newer);
          yield* Queue.offer(newer, {
            _tag: "SlashCommandsChanged",
            slashCommands: named("of the newer"),
          });
          yield* untilListed("of the newer");
          yield* settings.refreshSlashCommands(folder);
          yield* aWhile;
          const askedAfterTheNewer = harness.asked.length;
          yield* Queue.offer(older, {
            _tag: "SlashCommandsChanged",
            slashCommands: named("of the older"),
          });
          yield* untilListed("of the older");
          harness.answers.next = Effect.succeed(answerOf("small", "asked again"));
          yield* Effect.forEach([older, newer], Queue.shutdown);
          yield* until(
            () => harness.asked.length === 2,
            "another asking",
            sending.slashMenuOpened(sessionId),
          );
          yield* untilListed("asked again");

          assert.strictEqual(askedAfterTheNewer, 1);
        }).pipe(Effect.provide(servicesOn(harness.adapter, yield* throwawayDataFolder)));
      }),
  );
});

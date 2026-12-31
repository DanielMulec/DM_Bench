import { assert, describe, it } from "@effect/vitest";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Scheduler,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import type { HarnessAnswer } from "./harness-contract.ts";
import type { RunningHost } from "./host.ts";
import { Allow, ImageId, QueuedMessageId, SlashCommand } from "./shapes.ts";
import type { SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";
import {
  inDatabase,
  newMessageId,
  newRequestId,
  onItsWay,
  refusalOf,
} from "./test-support/client-requests.ts";
import {
  adapterWith,
  declaring,
  isAnswered,
  itemOpen,
  messagesIn,
  png,
  queue,
  queueHeld,
  readHeldUp,
  startedTexts,
  takesOnDefault,
  textsIn,
  waitingIds,
  waitingIn,
  working,
} from "./test-support/queues.ts";
import { servedRequests, until } from "./test-support/served-requests.ts";
import { untilDeclared } from "./test-support/settings.ts";
import { slowingAFiber } from "./test-support/slowed-fiber.ts";
import {
  access,
  asksInItsTurn,
  asksInTheBackground,
  connect,
  ended,
  endsOf,
  hostOfItsOwn,
  itsWords,
  newSession,
  requestId,
  send,
  startsATask,
  taskId,
  throwawayDataFolder,
  toMillis,
  turnRequestId,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
  warmAdapterFixture,
  wholeOf,
  worksOn,
  worksOnThenReads,
} from "./test-support/warm-streams.ts";
import type { WarmAdapterFixture } from "./test-support/warm-streams.ts";

const queuedAs = (id: SessionItemId) => QueuedMessageId.make(id);

/** What a Harness was handed, in the order it was: with its stream, into it or into a Turn. */
const handedTo = ({ seen, starts }: WarmAdapterFixture) => [
  ...starts.map(({ message }) => message.text),
  ...seen.startTurns.map(({ message }) => message.text),
  ...seen.sentInto,
];

const receiptsOf = (dataFolder: string, id: string) =>
  inDatabase(dataFolder, (db) => db.prepare("SELECT 1 FROM receipts WHERE request_id = ?").all(id))
    .length;

const owedIn = (dataFolder: string) =>
  inDatabase(dataFolder, (db) => db.prepare("SELECT 1 FROM owed_work").all()).length;

const sendNow = (client: HostClient, sessionId: SessionId, id: SessionItemId) =>
  client.SendQueuedNow({ sessionId, messageId: queuedAs(id) });

const refusedForOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const failure = Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined;
  return failure !== undefined && "refusedFor" in failure ? failure.refusedFor : undefined;
};

/** What of a Session an action can change; a Snapshot of its Turn may be saved meanwhile. */
const shownOf = (whole: WholeSession) => ({
  queue: whole.queue,
  items: whole.items,
  ends: endsOf(whole),
});

/** Queued Messages in a held queue, no Turn running, by their texts. */
const heldWith = Effect.fnUntraced(function* (
  texts: ReadonlyArray<string>,
  fixture: WarmAdapterFixture = warmAdapterFixture(),
) {
  const session = yield* working(fixture);
  const { client, sessionId } = session;
  const ids = yield* Effect.forEach(texts, (text) => queue(client, sessionId, text));
  yield* Queue.offer(fixture.control, ended("failed", itsWords));
  yield* untilEnded(client, sessionId, 1);
  const idOf = (text: string) =>
    ids[texts.indexOf(text)] ?? assert.fail(`Nothing is queued as ${text}`);
  return { ...session, idOf };
});

/** As `heldWith`, once the Harness has started a Turn by itself. */
const heldWhileATurnRuns = Effect.fnUntraced(function* (texts: ReadonlyArray<string>) {
  const session = yield* heldWith(texts);
  yield* Queue.offer(session.fixture.control, "startsATurn");
  yield* untilTurns(session.client, session.sessionId, 2);
  return session;
});

describe("sending a Queued Message now, while no Turn runs", () => {
  it.effect("starts its Turn ahead of the others, and releases a held queue", () =>
    Effect.gen(function* () {
      const { client, fixture, idOf, sessionId } = yield* heldWith(["One.", "Two.", "Three."]);

      const outcome = yield* sendNow(client, sessionId, idOf("Three."));
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.strictEqual(outcome, "sent");
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Three.", "One.", "Two."]);
      assert.deepStrictEqual(startedTexts(fixture), ["Three.", "One.", "Two."]);
      assert.strictEqual(messagesIn(whole)[1]?.queuedAs, idOf("Three."));
      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
    }),
  );

  it.effect("starts it with what it was sent with, in the Session's Permission Mode", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(
        adapterWith(fixture, { plan: true, askDeclarations: () => Effect.succeed(declaring) }),
      );
      const sessionId = yield* newSession(client);
      yield* untilDeclared(client, sessionId);
      yield* send(client, sessionId, worksOn);
      yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" }, plan: true });
      const id = yield* queue(client, sessionId, "Plan it.");
      yield* client.ChangeSessionSettings({ sessionId, picks: { model: null }, plan: false });
      yield* client.StopTurn({ sessionId });
      yield* untilEnded(client, sessionId, 1);
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });

      yield* sendNow(client, sessionId, id);
      const whole = yield* untilEnded(client, sessionId, 2);
      const { permissionMode, picks, plan } = fixture.starts.at(-1) ?? assert.fail("None began.");

      assert.deepStrictEqual(
        { permissionMode, picks: { ...picks }, plan },
        { permissionMode: "askForApproval", picks: { model: "big" }, plan: true },
      );
      assert.strictEqual(whole.turns[1]?.permissionMode, "askForApproval");
    }),
  );

  it.effect(
    "is refused where its Turn would need a new stream while a Background Task is open, which goes on",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(0, takesOnDefault);
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, worksOn);
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
        const id = yield* queue(client, sessionId, "On the big one.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const before = yield* untilWhole(client, sessionId, queueHeld);

        const refused = yield* Effect.exit(sendNow(client, sessionId, id));
        const after = yield* wholeOf(client, sessionId);

        assert.strictEqual(refusalOf(refused), "backgroundTasksRunning");
        assert.isTrue(itemOpen(taskId)(after));
        assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["On the big one."] });
        assert.deepStrictEqual(shownOf(after), shownOf(before));
        assert.deepStrictEqual([fixture.seen.opened, fixture.seen.ending], [1, 0]);
      }),
  );

  const ownNew = new SlashCommand({
    name: "new",
    description: "",
    argumentHint: "",
    otherNames: [],
    origin: "user",
  });
  for (const { goesWrong, name, reason, text } of [
    {
      name: "a Slash Command that DM Bench holds back by then",
      text: "/new start over",
      reason: "commandHeldBack",
      goesWrong: ({ control, seen }: WarmAdapterFixture, client: HostClient) =>
        Effect.gen(function* () {
          const before = seen.emittedReportTags.length;
          yield* Queue.offer(control, { _tag: "SlashCommandsChanged", slashCommands: [] });
          yield* untilSeen(client, () => seen.emittedReportTags.length > before);
        }),
    },
    {
      name: "one whose Model cannot run in the Permission Mode the Session has by then",
      text: "On the big one.",
      reason: "modeNotRunnable",
      goesWrong: (_: WarmAdapterFixture, client: HostClient, sessionId: SessionId) =>
        client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" }),
    },
    {
      name: "one whose stored image is gone",
      text: "Look.",
      reason: "imageNotFound",
      goesWrong: (_: WarmAdapterFixture, _client: HostClient, _id: SessionId, file: string) =>
        Effect.sync(() => rmSync(file)),
    },
  ]) {
    it.effect(`refuses ${name}, which stays queued in the held queue`, () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const answer = { ...declaring, slashCommands: [ownNew] };
        const { client, host } = yield* hostOfItsOwn(
          adapterWith(fixture, { askDeclarations: () => Effect.succeed(answer) }),
          dataFolder,
        );
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        const { id: image } = yield* hostImagesOf({ url: host.url, access }).store(png);
        yield* send(client, sessionId, worksOn);
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
        const itemId = newMessageId();
        yield* client.SendMessage({ sessionId, itemId, text, images: [image], queue: true });
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        yield* untilEnded(client, sessionId, 1);
        yield* goesWrong(fixture, client, sessionId, join(dataFolder, filesFolderName, image));

        const refused = yield* Effect.exit(sendNow(client, sessionId, itemId));
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(refusalOf(refused), reason);
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: [text] });
        assert.deepStrictEqual(endsOf(whole), ["failed"]);
        assert.deepStrictEqual(startedTexts(fixture), []);
      }),
    );
  }

  it.effect(
    "waits for what the Harness declares after a restart, and holds back no message sent meanwhile",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const first = yield* hostOfItsOwn(
          adapterWith(warmAdapterFixture(), { askDeclarations: () => Effect.succeed(declaring) }),
          dataFolder,
        );
        const sessionId = yield* newSession(first.client);
        yield* untilDeclared(first.client, sessionId);
        yield* send(first.client, sessionId, worksOn);
        yield* first.client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
        const id = yield* queue(first.client, sessionId, "On the big one.");
        yield* first.client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* first.stopHost;
        const fixture = warmAdapterFixture();
        const answers = yield* Queue.unbounded<HarnessAnswer | null>();
        let asks = 0;
        const askDeclarations = () => {
          asks += 1;
          return Queue.take(answers);
        };
        const { client } = yield* hostOfItsOwn(
          adapterWith(fixture, { askDeclarations }),
          dataFolder,
        );

        const sending = yield* onItsWay(client, sendNow(client, sessionId, id));
        yield* untilSeen(client, () => asks === 1);
        yield* send(client, sessionId, "Meanwhile.");
        const meanwhile = yield* untilEnded(client, sessionId, 2);
        yield* Queue.offer(answers, declaring);
        const sent = yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(textsIn(meanwhile), [worksOn, "Meanwhile."]);
        assert.isTrue(Exit.isSuccess(sent));
        assert.deepStrictEqual(textsIn(whole), [worksOn, "Meanwhile.", "On the big one."]);
        assert.deepStrictEqual(endsOf(whole).slice(1), ["completed", "completed"]);
      }),
  );
});

describe("sending a Queued Message now, while a Turn runs", () => {
  it.effect("hands it into the Turn, which goes on, and leaves a held queue held", () =>
    Effect.gen(function* () {
      const { client, fixture, idOf, sessionId } = yield* heldWhileATurnRuns(["One.", "Two."]);

      const outcome = yield* sendNow(client, sessionId, idOf("Two."));
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.strictEqual(outcome, "sent");
      assert.deepStrictEqual(fixture.seen.sentInto, ["Two."]);
      assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage"]);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["One."] });
      assert.deepStrictEqual(
        whole.items.flatMap(({ content, turnId }) =>
          content._tag === "UserMessage" && content.queuedAs !== null
            ? [[content.text, content.queuedAs, turnId]]
            : [],
        ),
        [["Two.", queuedAs(idOf("Two.")), whole.turns[1]?.id ?? null]],
      );
      assert.deepStrictEqual(endsOf(whole), ["failed", "completed"]);
    }),
  );

  for (const { capabilities, name, text } of [
    { name: "a Slash Command", text: "/compact", capabilities: undefined },
    { name: "one the Harness does not take while it works", text: "Last.", capabilities: [] },
  ]) {
    it.effect(`moves ${name} to the front, where it waits, and stops nothing`, () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(
          adapterWith(fixture, capabilities === undefined ? {} : { capabilities }),
        );
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* queue(client, sessionId, "One.");
        yield* queue(client, sessionId, "Two.");
        const id = yield* queue(client, sessionId, text);

        const outcomes = [
          yield* sendNow(client, sessionId, id),
          yield* sendNow(client, sessionId, id),
        ];
        const waiting = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual(outcomes, ["waitsInFront", "waitsInFront"]);
        assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: [text, "One.", "Two."] });
        assert.strictEqual(waitingIds(waiting)[0], id);
        assert.deepStrictEqual(endsOf(waiting), [null]);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
        assert.deepStrictEqual(textsIn(whole), [worksOn, text, "One.", "Two."]);
      }),
    );
  }

  it.effect(
    "is refused while the Turn is being stopped, but for a Slash Command, which goes to the front",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* working();
        const id = yield* queue(client, sessionId, "One.");
        const command = yield* queue(client, sessionId, "/compact");
        fixture.holdTheStop();
        yield* client.StopTurn({ sessionId });

        const refused = yield* Effect.exit(sendNow(client, sessionId, id));
        const moved = yield* sendNow(client, sessionId, command);
        const whole = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, "stopEnds");
        const stopped = yield* untilEnded(client, sessionId, 1);

        assert.strictEqual(refusalOf(refused), "turnStopping");
        assert.strictEqual(moved, "waitsInFront");
        assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["/compact", "One."] });
        assert.deepStrictEqual(waitingIn(stopped), { held: true, texts: ["/compact", "One."] });
        assert.deepStrictEqual(fixture.seen.sentInto, []);
      }),
  );

  it.effect("is refused where the Turn runs in another Permission Mode, and stays queued", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      const id = yield* queue(client, sessionId, "One.");
      yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });

      const refused = yield* Effect.exit(sendNow(client, sessionId, id));
      const direct = yield* Effect.exit(send(client, sessionId, "Direct."));
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(refusalOf(refused), refusalOf(direct));
      assert.strictEqual(refusalOf(refused), "permissionModeChanged");
      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: ["One."] });
      assert.deepStrictEqual(endsOf(whole), [null]);
      assert.deepStrictEqual(fixture.seen.sentInto, []);
    }),
  );

  it.effect(
    "stands again where it waited, with its own picks, where the Turn ended before the Harness got it",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, worksOnThenReads);
        yield* queue(client, sessionId, "One.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
        const id = yield* queue(client, sessionId, "Two, on the big one.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* queue(client, sessionId, "Three.");

        yield* sendNow(client, sessionId, id);
        const inTheTurn = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const failed = yield* untilEnded(client, sessionId, 1);
        yield* fixture.openTheGate;
        const [, back] = failed.queue.messages;
        const outcome = yield* client.SendQueuedNow({
          sessionId,
          messageId: back?.id ?? assert.fail("Nothing came back."),
        });
        yield* untilEnded(client, sessionId, 4);

        assert.deepStrictEqual(waitingIn(inTheTurn).texts, ["One.", "Three."]);
        assert.deepStrictEqual(waitingIn(failed), {
          held: true,
          texts: ["One.", "Two, on the big one.", "Three."],
        });
        assert.strictEqual(outcome, "sent");
        assert.deepStrictEqual(
          fixture.seen.startTurns.map(({ message, picks }) => [message.text, { ...picks }]),
          [
            ["Two, on the big one.", { model: "big" }],
            ["One.", {}],
            ["Three.", {}],
          ],
        );
      }),
  );
});

describe("sending a Queued Message now, while the running Turn ends", () => {
  it.effect("starts its Turn where that has ended by the time its images are read", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, host, sessionId } = yield* working();
      const { id: image } = yield* hostImagesOf({ url: host.url, access }).store(png);
      yield* queue(client, sessionId, "Behind it.");
      const itemId = newMessageId();
      const message = { sessionId, itemId, text: "With a picture.", images: [image] };
      yield* client.SendMessage({ ...message, queue: true });
      const reading = yield* readHeldUp(join(dataFolder, filesFolderName, image));
      const other = yield* connect(host);

      const sending = yield* Effect.forkChild(Effect.exit(sendNow(other, sessionId, itemId)));
      yield* untilSeen(client, reading.isRead);
      yield* Queue.offer(fixture.control, ended("failed", itsWords));
      const meanwhile = yield* untilEnded(client, sessionId, 1);
      yield* reading.goesOn;
      const outcome = yield* Fiber.join(sending);
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(waitingIn(meanwhile), {
        held: true,
        texts: ["Behind it.", "With a picture."],
      });
      assert.deepStrictEqual(outcome, Exit.succeed("sent"));
      assert.deepStrictEqual(fixture.seen.sentInto, []);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "With a picture.", "Behind it."]);
      assert.deepStrictEqual(endsOf(whole), ["failed", "completed", "completed"]);
    }),
  );
});

describe("sending a Queued Message now, while a Harness Request is open", () => {
  for (const { asks, name, open } of [
    { name: "of the running Turn", asks: asksInItsTurn, open: turnRequestId },
    { name: "of a Background Task", asks: asksInTheBackground, open: requestId },
  ]) {
    it.effect(`is refused where that is one ${name}, and can be asked again once answered`, () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asks);
        yield* untilWhole(client, sessionId, itemOpen(open));
        const id = yield* queue(client, sessionId, "Next.");
        const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };

        const refused = yield* Effect.exit(client.SendQueuedNow(asked));
        const whole = yield* wholeOf(client, sessionId);
        yield* client.AnswerRequest({ sessionId, itemId: open, answer: new Allow({}) });
        yield* untilWhole(client, sessionId, isAnswered(open));
        const again = yield* Effect.exit(client.SendQueuedNow(asked));

        assert.strictEqual(refusalOf(refused), "requestOpen");
        assert.deepStrictEqual(refusedForOf(refused), { _tag: "OpenRequest", itemId: open });
        assert.deepStrictEqual(waitingIn(whole), { held: false, texts: ["Next."] });
        assert.isTrue(itemOpen(open)(whole));
        assert.isUndefined(refusalOf(again));
      }),
    );
  }

  it.effect(
    "is refused where the request is being saved meanwhile, and leaves a Slash Command where it waits",
    () =>
      Effect.gen(function* () {
        let asking: Fiber.Fiber<unknown, unknown> | undefined;
        const seen = { requestOnItsWay: false, requestSaved: false, noneOpen: false };
        const { scheduler } = yield* slowingAFiber((sql, rows, fiber) => {
          if (fiber === asking && !seen.requestOnItsWay) {
            seen.requestOnItsWay = true;
            scheduler.slowDown(fiber);
          } else if (seen.requestOnItsWay && sql.includes("AND kind =") && rows === 0) {
            seen.noneOpen = true;
          }
          seen.requestSaved ||= fiber === asking && sql.includes("INSERT INTO session_items");
        });
        const fixture = warmAdapterFixture();
        const { runTurn } = fixture.module.harnessAdapter();
        const notingWhoAsks: typeof runTurn = (start, inputs) => {
          const { reports, takesTurn } = runTurn(start, inputs);
          const noted = Stream.tap(reports, ({ _tag }) =>
            Effect.sync(() => {
              asking = _tag === "ItemReported" ? Fiber.getCurrent() : undefined;
            }),
          );
          return { reports: noted, takesTurn };
        };
        yield* Effect.gen(function* () {
          const { client } = yield* hostOfItsOwn(adapterWith(fixture, { runTurn: notingWhoAsks }));
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, worksOn);
          yield* queue(client, sessionId, "One.");
          const id = yield* queue(client, sessionId, "/compact");

          const sending = yield* Effect.gen(function* () {
            yield* Queue.offer(fixture.control, "offersNoAllowForSession");
            yield* scheduler.stepUntil(() => seen.requestOnItsWay);
            const asked = yield* onItsWay(client, sendNow(client, sessionId, id));
            assert.isFalse(seen.requestSaved);
            yield* scheduler.stepUntil(() => seen.noneOpen || seen.requestSaved);
            return asked;
          }).pipe(Effect.ensuring(Effect.sync(() => scheduler.atFullSpeed())));
          const outcome = yield* Fiber.join(sending);
          const whole = yield* wholeOf(client, sessionId);

          assert.strictEqual(refusalOf(outcome), "requestOpen");
          assert.isTrue(itemOpen(turnRequestId)(whole));
          assert.deepStrictEqual(waitingIn(whole).texts, ["One.", "/compact"]);
        }).pipe(Effect.provideService(Scheduler.Scheduler, scheduler));
      }),
  );

  it.effect("is refused where only the save that moves a Slash Command finds the request", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      let looksThatFindNone = 0;
      const { ask, out, session, whole } = yield* servedRequests(
        warmAdapterFixture().module,
        dataFolder,
        {
          records: (records) => ({
            ...records,
            openRequestOf: (...asked) =>
              Effect.suspend(() => {
                if (looksThatFindNone === 0) {
                  return records.openRequestOf(...asked);
                }
                looksThatFindNone -= 1;
                return Effect.succeedNone;
              }),
          }),
        },
      );
      const sessionId = yield* session;
      const howEnded = (id: string) => out.find((answer) => answer.id === id)?.how;
      const sends = Effect.fnUntraced(function* (text: string, queued: boolean) {
        const itemId = newMessageId();
        yield* ask(0, itemId, "SendMessage", { sessionId, itemId, text, queue: queued });
        yield* until(() => howEnded(itemId) === "Success");
        return itemId;
      });
      const requestIsSaved = () =>
        inDatabase(dataFolder, (db) =>
          db.prepare("SELECT 1 FROM session_items WHERE id = ?").get(turnRequestId),
        ) !== undefined;
      yield* sends(asksInItsTurn, false);
      yield* until(requestIsSaved);
      yield* sends("One.", true);
      const messageId = yield* sends("/compact", true);
      const requestId = newRequestId();

      looksThatFindNone = 1;
      yield* ask(0, "now", "SendQueuedNow", { requestId, sessionId, messageId });
      yield* until(() => howEnded("now") !== undefined);

      assert.strictEqual(looksThatFindNone, 0);
      assert.strictEqual(howEnded("now"), "Failure");
      assert.deepStrictEqual(waitingIn(yield* whole(sessionId)).texts, ["One.", "/compact"]);
      assert.strictEqual(receiptsOf(dataFolder, requestId), 0);
    }),
  );
});

describe("sending a Queued Message now, while the open stream is asked to take the next one", () => {
  const askedAtTheEnd = Effect.gen(function* () {
    const answers = yield* Queue.unbounded<boolean>();
    const fixture = warmAdapterFixture(0, () => Queue.take(answers));
    const session = yield* working(fixture);
    const next = yield* queue(session.client, session.sessionId, worksOn);
    const other = yield* queue(session.client, session.sessionId, "Other.");
    yield* Queue.offer(fixture.control, "endsItsTurn");
    yield* untilSeen(session.client, () => fixture.seen.asked.length === 1);
    return { ...session, answers, next, other };
  });

  it.effect("finds the one asked for already sent, and hands another into its Turn", () =>
    Effect.gen(function* () {
      const { answers, client, fixture, next, other, sessionId } = yield* askedAtTheEnd;

      const same = yield* onItsWay(client, sendNow(client, sessionId, next));
      const another = yield* onItsWay(client, sendNow(client, sessionId, other));
      yield* Queue.offer(answers, true);
      const outcomes = yield* Effect.all([Fiber.join(same), Fiber.join(another)]);
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(outcomes, [
        Exit.succeed("alreadySent" as const),
        Exit.succeed("sent" as const),
      ]);
      assert.deepStrictEqual(textsIn(whole), [worksOn, worksOn, "Other."]);
      assert.deepStrictEqual(startedTexts(fixture), [worksOn]);
      assert.deepStrictEqual(fixture.seen.sentInto, ["Other."]);
      assert.deepStrictEqual(waitingIn(whole).texts, []);
    }),
  );

  it.effect("leaves the one asked for as it was sent, where an edit comes meanwhile", () =>
    Effect.gen(function* () {
      const { answers, client, next, sessionId } = yield* askedAtTheEnd;

      const editing = yield* onItsWay(
        client,
        client.EditQueuedMessage({
          sessionId,
          messageId: queuedAs(next),
          text: "Edited.",
          images: [],
        }),
      );
      yield* Queue.offer(answers, true);
      const outcome = yield* Fiber.join(editing);
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(outcome, Exit.succeed("alreadySent"));
      assert.deepStrictEqual(textsIn(whole), [worksOn, worksOn]);
    }),
  );
});

describe("Send now asked again under its id after it was refused", () => {
  it.effect(
    "is carried out once the Session's Permission Mode can run what it was queued with",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(
          adapterWith(fixture, { askDeclarations: () => Effect.succeed(declaring) }),
        );
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, worksOn);
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
        const id = yield* queue(client, sessionId, "On the big one.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        yield* untilEnded(client, sessionId, 1);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };

        const refused = yield* Effect.exit(client.SendQueuedNow(asked));
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const again = yield* client.SendQueuedNow(asked);

        assert.strictEqual(refusalOf(refused), "modeNotRunnable");
        assert.strictEqual(again, "sent");
      }),
  );

  it.effect("is refused as before once the Turn that was being stopped has ended", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      const id = yield* queue(client, sessionId, "One.");
      fixture.holdTheStop();
      yield* client.StopTurn({ sessionId });
      const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };

      const refused = yield* Effect.exit(client.SendQueuedNow(asked));
      yield* Queue.offer(fixture.control, "stopEnds");
      yield* untilEnded(client, sessionId, 1);
      const again = yield* Effect.exit(client.SendQueuedNow(asked));
      const waiting = yield* wholeOf(client, sessionId);
      const anew = yield* sendNow(client, sessionId, id);

      assert.strictEqual(refusalOf(refused), "turnStopping");
      assert.deepStrictEqual(again, refused);
      assert.deepStrictEqual(waitingIn(waiting), { held: true, texts: ["One."] });
      assert.strictEqual(anew, "sent");
    }),
  );

  const offeringNothing: HarnessAnswer = {
    slashCommands: [],
    declare: () => ({ options: [], unsupportedModes: [] }),
  };
  for (const { change, detail, lacks, what } of [
    {
      what: "a Model",
      change: { picks: { model: "big" } },
      lacks: { plan: true, askDeclarations: () => Effect.succeed(offeringNothing) },
      detail: "The Harness Adapter does not declare the Harness Option model.",
    },
    {
      what: "Plan",
      change: { plan: true },
      lacks: { plan: false, askDeclarations: () => Effect.succeed(declaring) },
      detail: "The Harness Adapter does not declare Plan.",
    },
  ]) {
    it.effect(`is refused as before where ${what} that was not offered is offered again`, () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const offers = { plan: true, askDeclarations: () => Effect.succeed(declaring) };
        const hostThat = (has: typeof offers) =>
          hostOfItsOwn(adapterWith(warmAdapterFixture(), has), dataFolder);
        const first = yield* hostThat(offers);
        const sessionId = yield* newSession(first.client);
        yield* untilDeclared(first.client, sessionId);
        yield* send(first.client, sessionId, worksOn);
        yield* first.client.ChangeSessionSettings({ sessionId, ...change });
        const id = yield* queue(first.client, sessionId, "As picked.");
        yield* first.stopHost;
        const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };

        const without = yield* hostThat(lacks);
        const refused = yield* Effect.exit(without.client.SendQueuedNow(asked));
        yield* without.stopHost;
        const { client } = yield* hostThat(offers);
        const again = yield* Effect.exit(client.SendQueuedNow(asked));
        const waiting = yield* wholeOf(client, sessionId);
        const anew = yield* sendNow(client, sessionId, id);

        assert.strictEqual(refusalOf(refused), "notRunnable");
        assert.include(String(refused), detail);
        assert.deepStrictEqual(again, refused);
        assert.deepStrictEqual(waitingIn(waiting), { held: true, texts: ["As picked."] });
        assert.strictEqual(anew, "sent");
      }),
    );
  }
});

/** Asks on a connection of its own, which `cut` closes while the Host still works on the request. */
const askedOnItsOwnConnection = Effect.fnUntraced(function* (
  host: Pick<RunningHost, "url">,
  asked: { readonly sessionId: SessionId; readonly messageId: QueuedMessageId } & {
    readonly requestId: ReturnType<typeof newRequestId>;
  },
) {
  const connection = yield* Scope.make();
  const client = yield* connect(host).pipe(Scope.provide(connection));
  yield* Effect.forkIn(Effect.exit(client.SendQueuedNow(asked)), connection);
  return { cut: Scope.close(connection, Exit.void) };
});

describe("Send now that is cut while the Host works on it", () => {
  const cuts = [
    { how: "by its Client, which goes away", hostStops: false },
    { how: "by the Host's stop", hostStops: true },
  ];

  for (const { hostStops, how } of cuts) {
    it.effect(
      `${how}, while the open stream is asked, leaves the message queued, and is carried out once when asked again`,
      () =>
        Effect.gen(function* () {
          const answers = yield* Queue.unbounded<boolean>();
          const first = warmAdapterFixture(0, () => Queue.take(answers));
          const { client, dataFolder, host, idOf, sessionId, stopHost } = yield* heldWith(
            ["One."],
            first,
          );
          const asked = {
            requestId: newRequestId(),
            sessionId,
            messageId: queuedAs(idOf("One.")),
          };
          const { cut } = yield* askedOnItsOwnConnection(host, asked);
          yield* untilSeen(client, () => first.seen.asked.length === 1);

          yield* hostStops ? stopHost : cut;
          const second = warmAdapterFixture();
          const now = hostStops ? (yield* hostOfItsOwn(second, dataFolder)).client : client;
          const waiting = yield* wholeOf(now, sessionId);
          const receipts = receiptsOf(dataFolder, asked.requestId);
          const again = yield* onItsWay(now, now.SendQueuedNow(asked));
          yield* untilSeen(now, () => hostStops || first.seen.asked.length === 2);
          yield* Queue.offerAll(answers, [true, true]);
          const outcome = yield* Fiber.join(again);
          const whole = yield* untilEnded(now, sessionId, 2);

          assert.deepStrictEqual(waitingIn(waiting), { held: true, texts: ["One."] });
          assert.strictEqual(receipts, 0);
          assert.deepStrictEqual(outcome, Exit.succeed("sent"));
          assert.deepStrictEqual(textsIn(whole), [worksOn, "One."]);
          assert.deepStrictEqual([...handedTo(first), ...handedTo(second)], [worksOn, "One."]);
        }),
    );
  }

  const handOversThatWait = [
    {
      goes: "into the running Turn",
      session: Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const dataFolder = yield* throwawayDataFolder;
        const { client, host, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        const id = yield* queue(client, sessionId, "One.");
        return { client, dataFolder, fixture, host, sessionId, stopHost, id };
      }),
      goesOn: ({ openTheGate }: WarmAdapterFixture) => Effect.asVoid(openTheGate),
      first: worksOnThenReads,
      turns: 1,
      endOfItsFirstTurn: "hostStopped" as const,
    },
    {
      goes: "as the start of a Turn",
      session: Effect.gen(function* () {
        const fixture = warmAdapterFixture("1 second", () => Effect.succeed(false));
        const held = yield* heldWith(["One."], fixture);
        return { ...held, id: held.idOf("One.") };
      }),
      goesOn: () => TestClock.adjust("2 seconds"),
      first: worksOn,
      turns: 2,
      endOfItsFirstTurn: "failed" as const,
    },
  ];

  for (const { first, goes, goesOn, endOfItsFirstTurn, session, turns } of handOversThatWait) {
    it.effect(
      `by its Client, which goes away once the message is saved ${goes}, hands it over once`,
      () =>
        Effect.gen(function* () {
          const { client, dataFolder, fixture, host, id, sessionId } = yield* session;
          const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };
          const { cut } = yield* askedOnItsOwnConnection(host, asked);
          yield* untilSeen(client, () => receiptsOf(dataFolder, asked.requestId) === 1);

          yield* cut;
          const handedBefore = handedTo(fixture);
          const again = yield* client.SendQueuedNow(asked);
          yield* goesOn(fixture);
          const whole = yield* untilEnded(client, sessionId, turns);
          yield* untilSeen(client, () => owedIn(dataFolder) === 0);

          assert.deepStrictEqual(handedBefore, [first]);
          assert.strictEqual(again, "sent");
          assert.deepStrictEqual(handedTo(fixture), [first, "One."]);
          assert.deepStrictEqual(textsIn(whole), [first, "One."]);
          assert.deepStrictEqual(waitingIn(whole).texts, []);
        }),
    );

    it.effect(
      `by the Host's stop once the message is saved ${goes}, hands it to nothing at its next start: it waits in the held queue, and goes once, behind the next message`,
      () =>
        Effect.gen(function* () {
          const { client, dataFolder, fixture, host, id, sessionId, stopHost } = yield* session;
          const asked = { requestId: newRequestId(), sessionId, messageId: queuedAs(id) };
          yield* askedOnItsOwnConnection(host, asked);
          yield* untilSeen(client, () => receiptsOf(dataFolder, asked.requestId) === 1);

          yield* stopHost;
          const next = warmAdapterFixture();
          const { client: now } = yield* hostOfItsOwn(next, dataFolder);
          const again = yield* now.SendQueuedNow(asked);
          const cutOff = yield* wholeOf(now, sessionId);
          const owed = owedIn(dataFolder);
          const handedAtTheStart = [...handedTo(fixture), ...handedTo(next)];
          yield* send(now, sessionId, "Next.");
          const whole = yield* untilEnded(now, sessionId, cutOff.turns.length + 2);

          assert.strictEqual(again, "sent");
          assert.deepStrictEqual(endsOf(cutOff), [endOfItsFirstTurn]);
          assert.deepStrictEqual(textsIn(cutOff), [first]);
          assert.deepStrictEqual(waitingIn(cutOff), { held: true, texts: ["One."] });
          assert.strictEqual(owed, 0);
          assert.deepStrictEqual(handedAtTheStart, [first]);
          assert.deepStrictEqual(handedTo(next), ["Next.", "One."]);
          assert.deepStrictEqual(textsIn(whole), [first, "Next.", "One."]);
          assert.deepStrictEqual(waitingIn(whole).texts, []);
        }),
    );
  }
});

describe("an edit of a Queued Message", () => {
  it.effect(
    "replaces its text and images, keeps its id, its place and the hold, and lets the Host remove an image it dropped",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, host, sessionId } = yield* working();
        const images = hostImagesOf({ url: host.url, access });
        const dropped = yield* images.store(png);
        const added = yield* images.store(png);
        const id = newMessageId();
        yield* queue(client, sessionId, "Before.");
        const message = { sessionId, itemId: id, text: "As sent.", images: [dropped.id] };
        yield* client.SendMessage({ ...message, queue: true });
        yield* queue(client, sessionId, "After.");
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 1);
        const fileOf = (image: string) => join(dataFolder, filesFolderName, image);

        const outcome = yield* client.EditQueuedMessage({
          sessionId,
          messageId: queuedAs(id),
          text: "Edited.",
          images: [added.id],
        });
        const edited = yield* wholeOf(client, sessionId);
        const droppedIsThere = existsSync(fileOf(dropped.id));
        yield* toMillis(Duration.toMillis("49 hours"));
        yield* untilSeen(client, () => !existsSync(fileOf(dropped.id)));
        yield* sendNow(client, sessionId, id);
        yield* untilEnded(client, sessionId, 4);

        assert.strictEqual(outcome, "changed");
        assert.deepStrictEqual(waitingIn(edited), {
          held: true,
          texts: ["Before.", "Edited.", "After."],
        });
        assert.strictEqual(waitingIds(edited)[1], id);
        assert.deepStrictEqual(edited.queue.messages[1]?.images, [added]);
        assert.isTrue(droppedIsThere);
        assert.deepStrictEqual(
          [...fixture.starts, ...fixture.seen.startTurns].flatMap(({ message: handed }) =>
            handed.text === "Edited." ? [handed.images.length] : [],
          ),
          [1],
        );
      }),
  );

  it.effect("is refused for nothing, a held-back command and an image that is not stored", () =>
    Effect.gen(function* () {
      const { client, idOf, sessionId } = yield* heldWith(["As sent."]);
      const before = yield* wholeOf(client, sessionId);
      const edit = { sessionId, messageId: queuedAs(idOf("As sent.")), images: [] };

      const refused = yield* Effect.all([
        Effect.exit(client.EditQueuedMessage({ ...edit, text: " \n" })),
        Effect.exit(client.EditQueuedMessage({ ...edit, text: "/clear" })),
        Effect.exit(
          client.EditQueuedMessage({
            ...edit,
            text: "Look.",
            images: [ImageId.make(randomUUID())],
          }),
        ),
      ]);
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(refused.map(refusalOf), [
        "messageEmpty",
        "commandHeldBack",
        "imageNotFound",
      ]);
      assert.deepStrictEqual(shownOf(after), shownOf(before));
    }),
  );
});

describe("a removal and a move of a Queued Message", () => {
  it.effect("change the one message, and leave a held queue held", () =>
    Effect.gen(function* () {
      const { client, idOf, sessionId } = yield* heldWith(["One.", "Two.", "Three."]);
      const move = (text: string, to: "up" | "down") =>
        client.MoveQueuedMessage({ sessionId, messageId: queuedAs(idOf(text)), move: to });
      const waiting = Effect.map(wholeOf(client, sessionId), waitingIn);

      const seen = [];
      for (const change of [
        move("Three.", "up"),
        move("One.", "down"),
        move("Three.", "up"),
        move("Two.", "down"),
        client.RemoveQueuedMessage({ sessionId, messageId: queuedAs(idOf("One.")) }),
      ]) {
        assert.strictEqual(yield* change, "changed");
        seen.push(yield* waiting);
      }

      assert.deepStrictEqual(
        seen,
        [
          ["One.", "Three.", "Two."],
          ["Three.", "One.", "Two."],
          ["Three.", "One.", "Two."],
          ["Three.", "One.", "Two."],
          ["Three.", "Two."],
        ].map((texts) => ({ held: true, texts })),
      );
      assert.strictEqual((yield* wholeOf(client, sessionId)).turns.length, 1);
    }),
  );

  it.effect("hold for the order the messages go out in, also behind one sent later", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      const first = yield* queue(client, sessionId, "One.");
      yield* queue(client, sessionId, "Two.");
      yield* client.MoveQueuedMessage({ sessionId, messageId: queuedAs(first), move: "down" });
      const last = yield* queue(client, sessionId, "Three.");
      yield* client.MoveQueuedMessage({ sessionId, messageId: queuedAs(last), move: "up" });

      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(textsIn(whole), [worksOn, "Two.", "Three.", "One."]);
    }),
  );
});

type ActionExit = Exit.Exit<string, { readonly _tag: string }>;

/** Each action on a Queued Message, under a request id of its own. */
const everyAction = (
  client: HostClient,
  sessionId: SessionId,
  id: SessionItemId,
): ReadonlyArray<Effect.Effect<ActionExit>> => {
  const messageId = queuedAs(id);
  const of = () => ({ requestId: newRequestId(), sessionId, messageId });
  const [now, edit, removal, move] = [of(), of(), of(), of()];
  return [
    Effect.exit(client.SendQueuedNow(now)),
    Effect.exit(client.EditQueuedMessage({ ...edit, text: "Edited.", images: [] })),
    Effect.exit(client.RemoveQueuedMessage(removal)),
    Effect.exit(client.MoveQueuedMessage({ ...move, move: "down" })),
  ];
};

describe("an action on a message that no longer waits", () => {
  it.effect("changes nothing and says that it was already sent, each time it is asked", () =>
    Effect.gen(function* () {
      const { client, idOf, sessionId } = yield* heldWhileATurnRuns(["One.", "Two."]);
      yield* sendNow(client, sessionId, idOf("One."));
      const before = yield* untilEnded(client, sessionId, 2);

      const actions = everyAction(client, sessionId, idOf("One."));
      const outcomes = yield* Effect.all([...actions, ...actions]);
      const after = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(
        outcomes,
        outcomes.map(() => Exit.succeed("alreadySent")),
      );
      assert.strictEqual(outcomes.length, 8);
      assert.deepStrictEqual(shownOf(after), shownOf(before));
    }),
  );
});

describe("an action on a message that was removed", () => {
  it.effect(
    "changes nothing and says that it is not queued, once for the id it was asked by, which is refused with other content",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, idOf, sessionId } = yield* heldWhileATurnRuns(["One.", "Two."]);
        const messageId = queuedAs(idOf("One."));
        yield* client.RemoveQueuedMessage({ sessionId, messageId });
        const before = yield* wholeOf(client, sessionId);
        const of = () => ({ requestId: newRequestId(), sessionId, messageId });
        const edit = { ...of(), text: "Edited.", images: [] };
        const removal = of();
        const move = { ...of(), move: "down" } as const;
        const now = of();
        const actions = [
          client.EditQueuedMessage(edit),
          client.RemoveQueuedMessage(removal),
          client.MoveQueuedMessage(move),
          client.SendQueuedNow(now),
        ];

        const outcomes = yield* Effect.all([...actions, ...actions]);
        const saved = [edit, removal, move, now].map(({ requestId }) =>
          inDatabase(dataFolder, (db) =>
            db.prepare("SELECT outcome FROM receipts WHERE request_id = ?").all(requestId),
          ).map(({ outcome }) => outcome),
        );
        const refused = yield* Effect.all([
          Effect.exit(client.EditQueuedMessage({ ...edit, text: "Other." })),
          Effect.exit(
            client.RemoveQueuedMessage({ ...removal, messageId: queuedAs(idOf("Two.")) }),
          ),
          Effect.exit(client.MoveQueuedMessage({ ...move, move: "up" })),
          Effect.exit(client.SendQueuedNow({ ...now, messageId: queuedAs(idOf("Two.")) })),
        ]);
        const after = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(
          outcomes,
          outcomes.map(() => "notQueued"),
        );
        assert.strictEqual(outcomes.length, 8);
        assert.deepStrictEqual(saved, [["accepted"], ["accepted"], ["accepted"], ["accepted"]]);
        assert.deepStrictEqual(
          refused.map(refusalOf),
          saved.map(() => "RequestIdUsed"),
        );
        assert.deepStrictEqual(shownOf(after), shownOf(before));
      }),
  );
});

describe("an action asked twice under one id", () => {
  it.effect("is carried out once, and is refused under it with other content", () =>
    Effect.gen(function* () {
      const { client, dataFolder, idOf, sessionId } = yield* heldWith(["One.", "Two.", "Three."]);
      const of = (text: string) => ({
        requestId: newRequestId(),
        sessionId,
        messageId: queuedAs(idOf(text)),
      });
      const move = { ...of("Three."), move: "up" } as const;
      const edit = { ...of("One."), text: "One, edited.", images: [] };
      const removal = of("Two.");
      const now = of("Three.");

      yield* client.MoveQueuedMessage(move);
      yield* client.MoveQueuedMessage(move);
      const moved = yield* wholeOf(client, sessionId);
      yield* client.EditQueuedMessage(edit);
      yield* client.EditQueuedMessage({ ...edit, requestId: newRequestId(), text: "Again." });
      yield* client.EditQueuedMessage(edit);
      const edited = yield* wholeOf(client, sessionId);
      const removals = [
        yield* client.RemoveQueuedMessage(removal),
        yield* client.RemoveQueuedMessage(removal),
      ];
      const sent = yield* Effect.all([client.SendQueuedNow(now), client.SendQueuedNow(now)], {
        concurrency: "unbounded",
      });
      const whole = yield* untilEnded(client, sessionId, 3);
      const refused = yield* Effect.all([
        Effect.exit(client.SendQueuedNow({ ...now, messageId: removal.messageId })),
        Effect.exit(client.EditQueuedMessage({ ...edit, text: "Other." })),
        Effect.exit(client.RemoveQueuedMessage({ ...removal, messageId: now.messageId })),
        Effect.exit(client.MoveQueuedMessage({ ...move, move: "down" })),
      ]);
      const receipts = inDatabase(dataFolder, (db) =>
        db.prepare("SELECT 1 FROM receipts WHERE kind LIKE '%Queue%'").all(),
      );

      assert.deepStrictEqual(waitingIn(moved).texts, ["One.", "Three.", "Two."]);
      assert.deepStrictEqual(waitingIn(edited).texts, ["Again.", "Three.", "Two."]);
      assert.deepStrictEqual(removals, ["changed", "changed"]);
      assert.deepStrictEqual(sent, ["sent", "sent"]);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Three.", "Again."]);
      assert.deepStrictEqual(
        refused.map(refusalOf),
        refused.map(() => "RequestIdUsed"),
      );
      assert.strictEqual(receipts.length, 5);
    }),
  );

  it.effect("is refused for a Session that is deleted", () =>
    Effect.gen(function* () {
      const { client, idOf, sessionId } = yield* heldWith(["One."]);
      yield* client.DeleteSession({ sessionId });

      const refused = yield* Effect.all(everyAction(client, sessionId, idOf("One.")));

      assert.deepStrictEqual(refused.map(refusalOf), [
        "sessionNotFound",
        "sessionNotFound",
        "SessionNotFound",
        "SessionNotFound",
      ]);
    }),
  );
});

describe("an action's change and its Receipt", () => {
  for (const { name, session } of [
    { name: "while no Turn runs", session: heldWith },
    { name: "while a Turn runs", session: heldWhileATurnRuns },
  ]) {
    it.effect(`are saved together or not at all, ${name}`, () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, idOf, sessionId } = yield* session(["One.", "Two."]);
        const actions = everyAction(client, sessionId, idOf("One."));
        const before = yield* wholeOf(client, sessionId);
        inDatabase(dataFolder, (db) =>
          db.exec(`CREATE TRIGGER no_receipts BEFORE INSERT ON receipts
                   BEGIN SELECT RAISE(ABORT, 'No Receipt is saved.'); END`),
        );

        const failed = yield* Effect.all(actions);
        const after = yield* wholeOf(client, sessionId);
        inDatabase(dataFolder, (db) => db.exec("DROP TRIGGER no_receipts"));
        const [sent] = yield* Effect.all(actions);

        assert.deepStrictEqual(
          failed.map(({ _tag }) => _tag),
          failed.map(() => "Failure"),
        );
        assert.deepStrictEqual(shownOf(after), shownOf(before));
        assert.deepStrictEqual(sent, Exit.succeed("sent"));
        yield* untilSeen(
          client,
          () => fixture.seen.sentInto.length + fixture.seen.startTurns.length > 0,
        );
        const whole = yield* wholeOf(client, sessionId);
        assert.strictEqual(textsIn(whole).filter((text) => text === "One.").length, 1);
      }),
    );
  }
});

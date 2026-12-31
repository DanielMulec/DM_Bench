import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Exit, Fiber, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import { followSession } from "./client/session-record.ts";
import type {
  DeclarationReport,
  HarnessAdapter,
  HarnessAnswer,
  TurnSettings,
} from "./harness-contract.ts";
import type { HostModule } from "./host.ts";
import {
  Allow,
  HarnessOption,
  HeldBack,
  ImagesNotRead,
  ModeNotRunnable,
  modelOption,
  OptionNotDeclared,
  OptionValue,
  SlashCommand,
  thinkingLevelOption,
} from "./shapes.ts";
import type { SessionId, SessionItemId, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";
import {
  inDatabase,
  knownOf,
  newMessageId,
  newRequestId,
  onItsWay,
  refusalOf,
  savedOf,
} from "./test-support/client-requests.ts";
import { held, servedRequests, until } from "./test-support/served-requests.ts";
import { settingsOf, untilDeclared } from "./test-support/settings.ts";
import {
  access,
  asksInItsTurn,
  asksInTheBackground,
  connect,
  declaresAndWorksOn,
  dropped,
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

/** Sends the message for the user who chose to queue it. */
const queue = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = newMessageId();
    yield* client.SendMessage({ sessionId, itemId, text, queue: true });
    return itemId;
  });

/** What of a Session these tests look at, as the Host sends it whole or a Client holds it. */
type Shown = Pick<WholeSession, "items" | "queue" | "turns">;

const waitingIds = ({ queue }: Shown) => queue.messages.map(({ id }): string => id);

const waitingIn = ({ queue: { held, messages } }: Shown) => ({
  held,
  texts: messages.map(({ text }) => text),
});

interface MessageInTheConversation {
  readonly id: SessionItemId;
  readonly text: string;
  readonly queuedAs: string | null;
}

const messagesIn = (whole: Shown): ReadonlyArray<MessageInTheConversation> =>
  whole.items.flatMap(({ content, id }) =>
    content._tag === "UserMessage" && !content.backInQueue
      ? [{ id, text: content.text, queuedAs: content.queuedAs }]
      : [],
  );

const textsIn = (whole: Shown) => messagesIn(whole).map(({ text }) => text);

const itemOpen = (id: SessionItemId) => (whole: Shown) =>
  whole.items.some((item) => item.id === id && item.closing === null);

const isAnswered = (id: SessionItemId) => (whole: Shown) =>
  whole.items.some((item) => item.id === id && item.closing !== null);

const openTurnsIn = ({ turns }: Shown) => turns.filter((turn) => turn.end === null).length;

/** Every state of the Session the Host tells a Client from now on, in their order. */
const following = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told: Array<Shown> = [];
  yield* followSession(client.OpenSession({ sessionId })).pipe(
    Stream.runForEach((shown) => Effect.sync(() => told.push(shown))),
    Effect.forkScoped,
  );
  yield* untilSeen(client, () => told.length > 0);
  return {
    told,
    until: (holds: (shown: Shown) => boolean) =>
      Effect.map(
        untilSeen(client, () => told.some(holds)),
        () => told.find(holds) ?? assert.fail("The Session did not come to stand so."),
      ),
  };
});

const waits = (text: string) => (shown: Shown) => waitingIn(shown).texts.includes(text);

const endedTurns = (count: number) => (shown: Shown) =>
  shown.turns.length === count && openTurnsIn(shown) === 0;

/**
 * Waits until the Host is through with the Queued Message whose Turn it is asking the open stream to
 * take: a message sent after that ask began is refused only behind it.
 */
const behindTheOneAsked = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const message = { sessionId, itemId: newMessageId(), text: "/clear" };
  assert.strictEqual(refusalOf(yield* Effect.exit(client.SendMessage(message))), "commandHeldBack");
});

const adapterWith = (
  { module }: WarmAdapterFixture,
  changed: Partial<HarnessAdapter>,
): { readonly module: HostModule } => ({
  module: {
    id: module.id,
    harnessAdapter: () => ({ ...module.harnessAdapter(), ...changed }),
  },
});

/** A Session whose Turn runs until the test ends it. */
const working = Effect.fnUntraced(function* (fixture: WarmAdapterFixture = warmAdapterFixture()) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, host, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, worksOn);
  return { client, dataFolder, fixture, host, sessionId, stopHost };
});

const startedTexts = ({ seen }: Pick<WarmAdapterFixture, "seen">) =>
  seen.startTurns.map(({ message }) => message.text);

describe("a message sent while a Turn runs", () => {
  it.effect("waits as a Queued Message or goes into the Turn, as the request says", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();

      const waits = yield* queue(client, sessionId, "Next.");
      const whileItWaits = yield* wholeOf(client, sessionId);
      const goesIn = yield* send(client, sessionId, "And this.");
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.deepStrictEqual(waitingIn(whileItWaits), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(textsIn(whileItWaits), [worksOn]);
      assert.deepStrictEqual(waitingIds(whileItWaits), [waits]);
      assert.deepStrictEqual(fixture.seen.sentInto, ["And this."]);
      assert.strictEqual(whole.items.find(({ id }) => id === goesIn)?.turnId, whole.turns[0]?.id);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "And this.", "Next."]);
      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
    }),
  );

  it.effect(
    "is no Session Item while it waits, and becomes one under an id the Host made, which names the one it waited under",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* working();

        const waits = yield* queue(client, sessionId, "Next.");
        const whileItWaits = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* untilEnded(client, sessionId, 2);
        const taken = messagesIn(whole).at(-1);

        assert.isFalse(whileItWaits.items.some(({ id }) => id === waits));
        assert.isFalse(whole.items.some(({ id }) => id === waits));
        assert.strictEqual(taken?.text, "Next.");
        assert.strictEqual(taken?.queuedAs, waits);
        assert.strictEqual(fixture.seen.startTurns[0]?.message.id, taken?.id);
      }),
  );

  it.effect("waits whatever the request says where it starts with a Slash Command", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* working();

      yield* send(client, sessionId, "/compact");
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: ["/compact"] });
    }),
  );

  it.effect("waits whatever the request says where the Harness takes none meanwhile", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(adapterWith(fixture, { capabilities: [] }));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOn);

      yield* send(client, sessionId, "Next.");
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(whole), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(fixture.seen.sentInto, []);
    }),
  );

  it.effect(
    "waits whatever the request says while the Turn is being stopped, and is sent once it has ended, behind what the stop had held",
    () =>
      Effect.gen(function* () {
        const { client, fixture, host, sessionId } = yield* working();
        yield* queue(client, sessionId, "First.");
        fixture.holdTheStop();
        yield* client.StopTurn({ sessionId });
        const stopping = yield* wholeOf(yield* connect(host), sessionId);

        yield* send(client, sessionId, "Second.");
        const queued = yield* wholeOf(client, sessionId);
        yield* Queue.offer(fixture.control, "stopEnds");
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(waitingIn(stopping), { held: true, texts: ["First."] });
        assert.deepStrictEqual(waitingIn(queued), { held: false, texts: ["First.", "Second."] });
        assert.deepStrictEqual(textsIn(whole), [worksOn, "First.", "Second."]);
        assert.deepStrictEqual(endsOf(whole), ["interrupted", "completed", "completed"]);
        assert.deepStrictEqual(
          [stopping, queued, whole].map(({ turns }) => turns[0]?.stopping),
          [true, true, false],
        );
      }),
  );

  it.effect("under one id twice is queued once, and under it with another choice refused", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      const message = { sessionId, itemId: newMessageId(), text: "Next.", queue: true };

      yield* client.SendMessage(message);
      yield* client.SendMessage(message);
      const intoTheTurn = yield* Effect.exit(client.SendMessage({ ...message, queue: false }));
      const waiting = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilEnded(client, sessionId, 2);
      yield* client.SendMessage(message);
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(waiting).texts, ["Next."]);
      assert.strictEqual(refusalOf(intoTheTurn), "itemIdTaken");
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Next."]);
      assert.deepStrictEqual(waitingIn(whole).texts, []);
    }),
  );
});

/** The fingerprint a Host kept of a message sent to it before a message could be queued. */
const fingerprintBeforeTheQueue = (sessionId: SessionId, text: string) =>
  createHash("sha256")
    .update(`["SendMessage",{"sessionId":"${sessionId}"},{"images":[],"text":"${text}"}]`)
    .digest("hex");

describe("a message whose Receipt is from before a message could be queued", () => {
  it.effect("is answered from it, unless it is sent again to be queued", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId } = yield* working();
      const message = { sessionId, itemId: newMessageId(), text: "Hello." };
      yield* client.SendMessage(message);
      inDatabase(dataFolder, (db) =>
        db
          .prepare("UPDATE receipts SET fingerprint = ? WHERE request_id = ?")
          .run(fingerprintBeforeTheQueue(sessionId, message.text), message.itemId),
      );

      yield* client.SendMessage(message);
      yield* client.SendMessage({ ...message, queue: false });
      const queued = yield* Effect.exit(client.SendMessage({ ...message, queue: true }));
      const whole = yield* untilEnded(client, sessionId, 1);

      assert.strictEqual(refusalOf(queued), "itemIdTaken");
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Hello."]);
      assert.deepStrictEqual(waitingIn(whole).texts, []);
    }),
  );
});

describe("a message sent while a Harness Request is open", () => {
  it.effect("waits though no Turn runs, and is sent once the request is answered", () =>
    Effect.gen(function* () {
      const { client } = yield* hostOfItsOwn(warmAdapterFixture());
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, asksInTheBackground);
      const { told, until } = yield* following(client, sessionId);
      yield* until(itemOpen(requestId));

      yield* send(client, sessionId, "Next.");
      const waiting = yield* until(waits("Next."));
      yield* client.AnswerRequest({ sessionId, itemId: requestId, answer: new Allow({}) });
      const whole = yield* until(endedTurns(2));

      assert.strictEqual(openTurnsIn(waiting), 0);
      assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(textsIn(whole), [asksInTheBackground, "Next."]);
      assert.isFalse(told.some((shown) => itemOpen(requestId)(shown) && shown.turns.length > 1));
    }),
  );

  it.effect(
    "waits though it was to go into the Turn, also past the answer, to the Turn's end",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInItsTurn);
        const { told, until } = yield* following(client, sessionId);
        yield* until(itemOpen(turnRequestId));

        yield* send(client, sessionId, "Next.");
        yield* until(waits("Next."));
        yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
        const answered = yield* until(
          (shown) => shown.turns.length > 0 && isAnswered(turnRequestId)(shown),
        );
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* until(endedTurns(2));
        const inTheFirstTurn = told
          .slice(told.indexOf(answered))
          .filter((shown) => shown.turns[0]?.end === null);

        assert.deepStrictEqual(waitingIn(answered), { held: false, texts: ["Next."] });
        assert.include(inTheFirstTurn, answered);
        assert.isTrue(inTheFirstTurn.every(waits("Next.")));
        assert.deepStrictEqual(fixture.seen.sentInto, []);
        assert.deepStrictEqual(textsIn(whole), [asksInItsTurn, "Next."]);
        assert.isTrue(told.every((shown) => openTurnsIn(shown) <= 1));
      }),
  );
});

const oneValue = (id: string, value: string) =>
  new HarnessOption({ id, name: null, values: [new OptionValue({ id: value, name: value })] });

/** Declares the Model "big", which cannot run under Full access, and the thinking level "high". */
const declaring: HarnessAnswer = {
  slashCommands: [],
  declare: ({ model }) => ({
    options: [oneValue(modelOption, "big"), oneValue(thinkingLevelOption, "high")],
    unsupportedModes: model === "big" ? ["fullAccess"] : [],
  }),
};

const planning = (fixture: WarmAdapterFixture) =>
  adapterWith(fixture, { plan: true, askDeclarations: () => Effect.succeed(declaring) });

const runWith = ({ permissionMode, picks, plan }: TurnSettings) => ({
  permissionMode,
  picks: { ...picks },
  plan,
});

describe("Queued Messages", () => {
  it.effect(
    "go out one at a time in their order, each with the Model, thinking level and Plan it was sent with and the Permission Mode the Session has by then, and leave what the Session is set to",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(planning(fixture));
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, worksOn);

        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "askForApproval",
          picks: { model: "big", thinkingLevel: "high" },
          plan: true,
        });
        yield* queue(client, sessionId, worksOn);
        const back = { model: null, thinkingLevel: null };
        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "fullAccess",
          picks: back,
          plan: false,
        });
        yield* queue(client, sessionId, "Last.");
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const { told, until } = yield* following(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const oneRuns = yield* until(({ turns }) => turns.length === 2);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* until(endedTurns(3));
        const { settings } = yield* settingsOf(client, sessionId);

        assert.deepStrictEqual(waitingIn(oneRuns), { held: false, texts: ["Last."] });
        assert.isTrue(told.every((shown) => openTurnsIn(shown) <= 1));
        assert.deepStrictEqual(startedTexts(fixture), [worksOn, "Last."]);
        assert.deepStrictEqual(fixture.seen.startTurns.map(runWith), [
          {
            permissionMode: "askForApproval",
            picks: { model: "big", thinkingLevel: "high" },
            plan: true,
          },
          { permissionMode: "askForApproval", picks: {}, plan: false },
        ]);
        assert.deepStrictEqual(runWith(settings), {
          permissionMode: "askForApproval",
          picks: {},
          plan: false,
        });
      }),
  );

  it.effect("wait for a Turn the Harness started by itself as for any other", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);
      yield* Queue.offer(fixture.control, "startsATurn");
      yield* untilTurns(client, sessionId, 2);
      const { told, until } = yield* following(client, sessionId);

      yield* queue(client, sessionId, "Next.");
      const waiting = yield* until(waits("Next."));
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* until(endedTurns(3));

      assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: ["Next."] });
      assert.isTrue(told.every((shown) => openTurnsIn(shown) <= 1));
      assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
      assert.deepStrictEqual(textsIn(whole), ["Hello.", "Next."]);
    }),
  );

  it.effect("go out while a Background Task is open", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, startsATask);
      yield* untilEnded(client, sessionId, 1);
      yield* send(client, sessionId, worksOn);

      yield* queue(client, sessionId, "Next.");
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.isTrue(itemOpen(taskId)(whole));
      assert.deepStrictEqual(textsIn(whole), [startsATask, worksOn, "Next."]);
    }),
  );

  it.effect("keep no idle stream open past its idle time", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      yield* queue(client, sessionId, "Next.");
      yield* Queue.offer(fixture.control, ended("failed", itsWords));
      yield* untilEnded(client, sessionId, 1);

      yield* toMillis(Duration.toMillis("29 minutes"));
      yield* client.DescribeHost();
      const openBefore = fixture.seen.open;
      yield* toMillis(Duration.toMillis("36 minutes"));
      yield* untilSeen(client, () => fixture.seen.open === 0);
      const whole = yield* wholeOf(client, sessionId);

      assert.strictEqual(openBefore, 1);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Next."] });
    }),
  );

  it.effect("are gone with their Session once it is deleted", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, sessionId } = yield* working();
      yield* queue(client, sessionId, "Next.");

      yield* client.DeleteSession({ sessionId });
      const left = inDatabase(dataFolder, (db) =>
        db.prepare("SELECT 1 FROM queued_messages").all(),
      );

      assert.deepStrictEqual(left, []);
      assert.deepStrictEqual(startedTexts(fixture), []);
      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

describe("a message sent into a Turn that ended before it was handed over", () => {
  it.effect(
    "waits where it was sent, behind those queued before it, and is shown no more where it stood",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOnThenReads);
        yield* queue(client, sessionId, "Queued before.");
        const further = yield* send(client, sessionId, "Sent into it.");
        yield* queue(client, sessionId, "Queued after.");

        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const failed = yield* untilEnded(client, sessionId, 1);
        yield* fixture.openTheGate;
        yield* send(client, sessionId, "Now.");
        const whole = yield* untilEnded(client, sessionId, 5);

        assert.deepStrictEqual(waitingIn(failed), {
          held: true,
          texts: ["Queued before.", "Sent into it.", "Queued after."],
        });
        assert.strictEqual(waitingIds(failed)[1], further);
        assert.deepStrictEqual(textsIn(failed), [worksOnThenReads]);
        assert.deepStrictEqual(textsIn(whole), [
          worksOnThenReads,
          "Now.",
          "Queued before.",
          "Sent into it.",
          "Queued after.",
        ]);
        assert.strictEqual(messagesIn(whole)[3]?.queuedAs, further);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
      }),
  );

  it.effect("goes out after a Turn that completed though the Harness dropped it", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, worksOnThenReads);
      yield* queue(client, sessionId, "Queued before.");
      yield* send(client, sessionId, dropped);
      yield* queue(client, sessionId, "Queued after.");

      yield* fixture.openTheGate;
      const whole = yield* untilEnded(client, sessionId, 3);

      // The stand-in drops the message as the start of a Turn too, which then fails.
      assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "failed"]);
      assert.deepStrictEqual(textsIn(whole), [worksOnThenReads, "Queued before.", dropped]);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Queued after."] });
    }),
  );
});

const queueHeld = ({ queue }: Shown) => queue.held;

const takesOnDefault = ({ picks }: TurnSettings) => Effect.succeed(picks["model"] === undefined);

describe("a held queue", () => {
  it.effect("is held by the user's stop, and by a restart of the Host, also after another", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId, stopHost } = yield* working();
      yield* queue(client, sessionId, "Next.");
      yield* client.StopTurn({ sessionId });
      const stopped = yield* untilEnded(client, sessionId, 1);
      yield* stopHost;

      const again = [warmAdapterFixture(), warmAdapterFixture(), warmAdapterFixture()];
      const seen = yield* Effect.forEach(again, (fixture) =>
        Effect.gen(function* () {
          const next = yield* hostOfItsOwn(fixture, dataFolder);
          const whole = yield* wholeOf(next.client, sessionId);
          yield* next.stopHost;
          return whole;
        }),
      );

      // What a Host took before it stopped, the next one would tell.
      const held = { held: true, texts: ["Next."] };
      assert.deepStrictEqual([stopped, ...seen].map(waitingIn), [held, held, held, held]);
      assert.deepStrictEqual(
        seen.map(({ turns }) => turns.length),
        [1, 1, 1],
      );
      assert.deepStrictEqual(
        again.map(({ starts }) => starts.length),
        [0, 0, 0],
      );
    }),
  );

  it.effect("is held by a restart though nothing held it before", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId, stopHost } = yield* working();
      yield* queue(client, sessionId, "Next.");
      const before = yield* wholeOf(client, sessionId);
      yield* stopHost;

      const fixture = warmAdapterFixture();
      const next = yield* hostOfItsOwn(fixture, dataFolder);
      const after = yield* wholeOf(next.client, sessionId);
      yield* next.stopHost;

      assert.deepStrictEqual(waitingIn(before), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(endsOf(after), ["hostStopped"]);
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Next."] });
      assert.strictEqual(fixture.starts.length, 0);
    }),
  );

  it.effect("is held by a stop that comes just after the Turn's end too", () =>
    Effect.gen(function* () {
      const answers = yield* Queue.unbounded<boolean>();
      const fixture = warmAdapterFixture(0, () => Queue.take(answers));
      const { client, sessionId } = yield* working(fixture);
      yield* queue(client, sessionId, "Next.");
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);

      yield* client.StopTurn({ sessionId });
      const stopped = yield* wholeOf(client, sessionId);
      yield* Queue.offerAll(answers, [true, true, true]);
      yield* send(client, sessionId, "Now.");
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(endsOf(stopped), ["completed"]);
      assert.deepStrictEqual(waitingIn(stopped), { held: true, texts: ["Next."] });
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", "Next."]);
    }),
  );

  it.effect(
    "is held by a failed Turn; a message sent then starts its Turn at once, and the held ones follow",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* working();
        yield* queue(client, sessionId, "Next.");
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        const failed = yield* untilEnded(client, sessionId, 1);

        yield* send(client, sessionId, "Now.");
        const whole = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(waitingIn(failed), { held: true, texts: ["Next."] });
        assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", "Next."]);
        assert.deepStrictEqual(waitingIn(whole), { held: false, texts: [] });
      }),
  );

  it.effect("stays held past a message into the running Turn and an answer", () =>
    Effect.gen(function* () {
      const { client, fixture, sessionId } = yield* working();
      yield* queue(client, sessionId, "Next.");
      yield* Queue.offer(fixture.control, ended("failed", itsWords));
      yield* untilEnded(client, sessionId, 1);
      yield* Queue.offer(fixture.control, "startsATurn");
      yield* untilTurns(client, sessionId, 2);

      yield* Queue.offer(fixture.control, "offersNoAllowForSession");
      yield* untilWhole(client, sessionId, itemOpen(turnRequestId));
      yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
      yield* untilWhole(client, sessionId, isAnswered(turnRequestId));
      yield* send(client, sessionId, "Into the Turn.");
      const held = yield* untilEnded(client, sessionId, 2);
      yield* send(client, sessionId, "Now.");
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(fixture.seen.sentInto, ["Into the Turn."]);
      assert.deepStrictEqual(waitingIn(held), { held: true, texts: ["Next."] });
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Into the Turn.", "Now.", "Next."]);
    }),
  );

  it.effect(
    "is held by a next message whose Turn would need a new stream while a Background Task is open, which goes on",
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
        yield* queue(client, sessionId, "On the big one.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
        yield* queue(client, sessionId, "Behind it.");

        yield* Queue.offer(fixture.control, "endsItsTurn");
        const held = yield* untilWhole(client, sessionId, queueHeld);
        yield* send(client, sessionId, "Now.");
        yield* untilEnded(client, sessionId, 3);
        const again = yield* untilWhole(client, sessionId, queueHeld);

        assert.isTrue(itemOpen(taskId)(held));
        assert.deepStrictEqual(
          held.queue.messages.map(({ text, waitsForBackgroundTasks }) => [
            text,
            waitsForBackgroundTasks,
          ]),
          [
            ["On the big one.", true],
            ["Behind it.", false],
          ],
        );
        assert.isTrue(itemOpen(taskId)(again));
        assert.deepStrictEqual(waitingIn(again).texts, ["On the big one.", "Behind it."]);
        assert.deepStrictEqual([fixture.seen.opened, fixture.seen.ending], [1, 0]);
      }),
  );
});

describe("the next Queued Message, while the open stream is asked whether it takes it", () => {
  const askedAtTheEnd = Effect.gen(function* () {
    const answers = yield* Queue.unbounded<boolean>();
    const fixture = warmAdapterFixture(0, () => Queue.take(answers));
    const session = yield* working(fixture);
    yield* queue(session.client, session.sessionId, worksOn);
    yield* Queue.offer(fixture.control, "endsItsTurn");
    yield* untilSeen(session.client, () => fixture.seen.asked.length === 1);
    return { ...session, answers };
  });

  it.effect("goes before a message sent meanwhile, which goes into its Turn", () =>
    Effect.gen(function* () {
      const { answers, client, fixture, sessionId } = yield* askedAtTheEnd;

      const meanwhile = { sessionId, itemId: newMessageId(), text: "Meanwhile." };
      const sending = yield* onItsWay(client, client.SendMessage(meanwhile));
      const underItsId = yield* Effect.exit(client.SendMessage({ ...meanwhile, text: "Other." }));
      yield* Queue.offer(answers, true);
      const sent = yield* Fiber.join(sending);
      const whole = yield* untilEnded(client, sessionId, 2);

      // The Host holds the id of a message for it from its admission on, before it was answered.
      assert.strictEqual(refusalOf(underItsId), "itemIdTaken");
      assert.isTrue(Exit.isSuccess(sent));

      assert.deepStrictEqual(startedTexts(fixture), [worksOn]);
      assert.deepStrictEqual(fixture.seen.sentInto, ["Meanwhile."]);
      assert.deepStrictEqual(textsIn(whole), [worksOn, worksOn, "Meanwhile."]);
      assert.strictEqual(fixture.seen.mostOpen, 1);
    }),
  );

  it.effect("waits for a Turn the Harness starts by itself meanwhile", () =>
    Effect.gen(function* () {
      const { answers, client, fixture, sessionId } = yield* askedAtTheEnd;

      yield* Queue.offer(fixture.control, "startsATurn");
      yield* untilTurns(client, sessionId, 2);
      yield* Queue.offer(answers, true);
      yield* behindTheOneAsked(client, sessionId);
      const waiting = yield* wholeOf(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilSeen(client, () => fixture.seen.asked.length === 2);
      yield* Queue.offer(answers, true);
      yield* untilTurns(client, sessionId, 3);
      const whole = yield* wholeOf(client, sessionId);

      assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: [worksOn] });
      assert.deepStrictEqual(endsOf(whole), ["completed", "completed", null]);
    }),
  );

  it.effect("goes nowhere once its Session is deleted meanwhile", () =>
    Effect.gen(function* () {
      const { answers, client, fixture, sessionId } = yield* askedAtTheEnd;

      const deleting = yield* onItsWay(client, client.DeleteSession({ sessionId }));
      const seen = Effect.exit(client.TellSessionSeen({ sessionId, endedTurn: null }));
      yield* Effect.repeat(seen, { until: (told) => refusalOf(told) === "SessionNotFound" });
      yield* Queue.offer(answers, true);
      const deleted = yield* Fiber.join(deleting);
      const itemId = newMessageId();
      const after = yield* Effect.exit(client.SendMessage({ sessionId, itemId, text: "After." }));

      assert.isTrue(Exit.isSuccess(deleted));
      assert.strictEqual(refusalOf(after), "sessionNotFound");

      assert.deepStrictEqual(startedTexts(fixture), []);
      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** Has a stored image's file hold up whoever reads it, until the test writes it. */
const readHeldUp = Effect.fnUntraced(function* (file: string) {
  rmSync(file);
  execFileSync("mkfifo", [file], { timeout: 10_000 });
  let written: number | undefined;
  const close = Effect.sync(() => {
    if (written !== undefined) {
      closeSync(written);
      written = undefined;
    }
  });
  yield* Effect.addFinalizer(() => close);
  return {
    /** Whether the file is being read: a pipe that nobody reads does not open (`open(2)`, ENXIO). */
    isRead: () => {
      try {
        written ??= openSync(file, constants.O_WRONLY | constants.O_NONBLOCK);
        return true;
      } catch {
        return false;
      }
    },
    goesOn: Effect.andThen(
      Effect.sync(() => {
        if (written !== undefined) {
          writeSync(written, png);
        }
        rmSync(file);
        writeFileSync(file, png);
      }),
      close,
    ),
  };
});

describe("a message that starts no Turn yet as the Turn before it ends", () => {
  it.effect("goes behind the Queued Messages that are free to go", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, host, sessionId } = yield* working();
      const other = yield* connect(host);
      const { id } = yield* hostImagesOf({ url: host.url, access }).store(png);
      const reading = yield* readHeldUp(join(dataFolder, filesFolderName, id));
      yield* queue(client, sessionId, "Queued before.");

      const itemId = newMessageId();
      const message = { sessionId, itemId, text: "With a picture.", images: [id] };
      const sending = yield* Effect.forkChild(Effect.exit(other.SendMessage(message)));
      yield* untilSeen(client, reading.isRead);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const meanwhile = yield* untilEnded(client, sessionId, 1);
      yield* reading.goesOn;
      const sent = yield* Fiber.join(sending);
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(waitingIn(meanwhile), { held: false, texts: ["Queued before."] });
      assert.isTrue(Exit.isSuccess(sent));
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Queued before.", "With a picture."]);
      assert.deepStrictEqual(startedTexts(fixture), ["Queued before.", "With a picture."]);
    }),
  );
});

const ownNew = new SlashCommand({
  name: "new",
  description: "",
  argumentHint: "",
  otherNames: [],
  origin: "user",
});

describe("a Queued Message that no Harness can be handed any more", () => {
  interface Waiting {
    readonly client: HostClient;
    readonly dataFolder: string;
    readonly fixture: WarmAdapterFixture;
    readonly image: string;
    readonly sessionId: SessionId;
  }
  const reports = ({ client, fixture }: Waiting, report: DeclarationReport) =>
    Effect.gen(function* () {
      const before = fixture.seen.emittedReportTags.length;
      yield* Queue.offer(fixture.control, report);
      yield* untilSeen(client, () => fixture.seen.emittedReportTags.length > before);
    });

  for (const { goesWrong, name, notSent, text } of [
    {
      name: "a Slash Command that DM Bench holds back by then",
      text: "/new start over",
      goesWrong: (waiting: Waiting) =>
        reports(waiting, { _tag: "SlashCommandsChanged", slashCommands: [] }),
      notSent: new HeldBack({ command: "new" }),
    },
    {
      name: "one whose Model cannot run in the Permission Mode the Session has by then",
      text: "On the big one.",
      goesWrong: ({ client, sessionId }: Waiting) =>
        client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" }),
      notSent: new ModeNotRunnable({ permissionMode: "fullAccess" }),
    },
    {
      name: "one whose Model the Harness no longer declares",
      text: "On the big one.",
      goesWrong: (waiting: Waiting) =>
        reports(waiting, {
          _tag: "HarnessAnswered",
          answer: {
            slashCommands: [ownNew],
            declare: () => ({ options: [], unsupportedModes: [] }),
          },
        }),
      notSent: new OptionNotDeclared({ option: modelOption }),
    },
    {
      name: "one whose stored image is gone",
      text: "Look.",
      goesWrong: ({ dataFolder, image }: Waiting) =>
        Effect.sync(() => rmSync(join(dataFolder, filesFolderName, image))),
      notSent: new ImagesNotRead({ refusal: "imageNotFound" }),
    },
  ]) {
    it.effect(
      `${name}: its Turn fails with the reason, it is handed over never, and the rest is held`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture();
          const dataFolder = yield* throwawayDataFolder;
          const answer = { ...declaring, slashCommands: [ownNew] };
          const module = adapterWith(fixture, { askDeclarations: () => Effect.succeed(answer) });
          const { client, host } = yield* hostOfItsOwn(module, dataFolder);
          const sessionId = yield* newSession(client);
          yield* untilDeclared(client, sessionId);
          const { id: image } = yield* hostImagesOf({ url: host.url, access }).store(png);
          yield* send(client, sessionId, worksOn);
          const queued = newMessageId();
          const message = { sessionId, itemId: queued, text, images: [image], queue: true };
          yield* client.ChangeSessionSettings({ sessionId, picks: { model: "big" } });
          yield* client.SendMessage(message);
          yield* client.ChangeSessionSettings({ sessionId, picks: { model: null } });
          yield* queue(client, sessionId, "Behind it.");

          yield* goesWrong({ client, dataFolder, fixture, image, sessionId });
          yield* Queue.offer(fixture.control, "endsItsTurn");
          const whole = yield* untilEnded(client, sessionId, 2);
          const failed = messagesIn(whole)[1];
          const itemId = failed?.id ?? assert.fail("The message is not in the conversation.");
          const handed = { asked: fixture.seen.asked.length, started: startedTexts(fixture) };
          yield* send(client, sessionId, "Now.");
          const after = yield* untilEnded(client, sessionId, 4);

          assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
          assert.deepStrictEqual(whole.turns[1]?.end?.notSent, notSent);
          assert.isNull(whole.turns[1]?.end?.message);
          assert.deepStrictEqual({ ...failed, id: null }, { id: null, text, queuedAs: queued });
          assert.deepStrictEqual(whole.items.find(({ id }) => id === itemId)?.closing, "cancelled");
          assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Behind it."] });
          assert.deepStrictEqual(handed, { asked: 0, started: [] });
          assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
          assert.strictEqual(savedOf(dataFolder, itemId).owed, 0);
          assert.deepStrictEqual(startedTexts(fixture), ["Now.", "Behind it."]);
          assert.deepStrictEqual(textsIn(after), [worksOn, text, "Now.", "Behind it."]);
        }),
    );
  }
});

describe("a Queued Message whose image is deleted while the open stream is asked whether it takes it", () => {
  it.effect("is handed over never: its Turn fails with the reason, and the rest is held", () =>
    Effect.gen(function* () {
      const answers = yield* Queue.unbounded<boolean>();
      const fixture = warmAdapterFixture(0, () => Queue.take(answers));
      const { client, dataFolder, host, sessionId } = yield* working(fixture);
      const { id } = yield* hostImagesOf({ url: host.url, access }).store(png);
      const message = { sessionId, itemId: newMessageId(), text: "Look.", images: [id] };
      yield* client.SendMessage({ ...message, queue: true });
      yield* queue(client, sessionId, "Behind it.");
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);

      rmSync(join(dataFolder, filesFolderName, id));
      yield* Queue.offer(answers, true);
      const whole = yield* untilEnded(client, sessionId, 2);
      const itemId = messagesIn(whole)[1]?.id ?? assert.fail("The message is not there.");

      const { message: words, notSent, reason } = whole.turns[1]?.end ?? assert.fail("It runs.");
      assert.deepStrictEqual(
        { words, notSent, reason },
        {
          words: null,
          notSent: new ImagesNotRead({ refusal: "imageNotFound" }),
          reason: "failed",
        },
      );
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Behind it."] });
      assert.deepStrictEqual([startedTexts(fixture), fixture.starts.length], [[], 1]);
      assert.strictEqual(knownOf(dataFolder, itemId), "never handed over");
      assert.strictEqual(savedOf(dataFolder, itemId).owed, 0);
    }),
  );
});

describe("the next Queued Message after a restart, before the Harness has declared anything", () => {
  const picksTheBigOne = { model: "big" };
  const offersNoModel: HarnessAnswer = {
    slashCommands: [ownNew],
    declare: () => ({ options: [], unsupportedModes: [] }),
  };
  const undeclared = new OptionNotDeclared({ option: modelOption });
  for (const { answer, name, notSent, picks, text } of [
    {
      name: "starts its Turn where it is the Project's own command by the answer",
      text: "/new start over",
      picks: {},
      answer: offersNoModel,
      notSent: null,
    },
    {
      name: "starts its Turn on its Model where the answer declares that",
      text: "On the big one.",
      picks: picksTheBigOne,
      answer: declaring,
      notSent: null,
    },
    {
      name: "fails where the answer does not declare its Model",
      text: "On the big one.",
      picks: picksTheBigOne,
      answer: offersNoModel,
      notSent: undeclared,
    },
    {
      name: "fails where it has a Model and the Harness gives no answer",
      text: "On the big one.",
      picks: picksTheBigOne,
      answer: null,
      notSent: undeclared,
    },
    {
      name: "starts its Turn where it has no picks and the Harness gives no answer",
      text: "On the default.",
      picks: {},
      answer: null,
      notSent: null,
    },
  ]) {
    it.effect(
      `${name}, which the Host asks for once and waits for, though no Client opens the settings`,
      () =>
        Effect.gen(function* () {
          const dataFolder = yield* throwawayDataFolder;
          const first = yield* hostOfItsOwn(
            adapterWith(warmAdapterFixture(), {
              askDeclarations: () => Effect.succeed({ ...declaring, slashCommands: [ownNew] }),
            }),
            dataFolder,
          );
          const sessionId = yield* newSession(first.client);
          yield* untilDeclared(first.client, sessionId);
          yield* send(first.client, sessionId, worksOn);
          yield* first.client.ChangeSessionSettings({ sessionId, picks });
          yield* queue(first.client, sessionId, text);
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
          yield* send(client, sessionId, "Now.");
          yield* untilSeen(client, () => asks === 1);
          const whileAsked = yield* untilEnded(client, sessionId, 2);
          yield* Queue.offer(answers, answer);
          const whole = yield* untilEnded(client, sessionId, 3);
          yield* settingsOf(client, sessionId);

          assert.deepStrictEqual(waitingIn(whileAsked), { held: false, texts: [text] });
          assert.deepStrictEqual(whole.turns[2]?.end?.notSent, notSent);
          assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", text]);
          assert.deepStrictEqual(
            fixture.seen.startTurns.map(({ message, picks: with_ }) => [message.text, with_]),
            notSent === null ? [[text, picks]] : [],
          );
          assert.strictEqual(asks, 1);
        }),
    );
  }
});

describe("a message sent while the Host waits for what the Harness declares, to start the next Queued Message's Turn", () => {
  /** After a restart: "Waits." is free to go, and the Harness is asked and gives no answer yet. */
  const askedForDeclarations = Effect.gen(function* () {
    const dataFolder = yield* throwawayDataFolder;
    const first = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
    const sessionId = yield* newSession(first.client);
    yield* send(first.client, sessionId, worksOn);
    yield* queue(first.client, sessionId, "Waits.");
    yield* first.stopHost;

    const fixture = warmAdapterFixture();
    const answers = yield* Queue.unbounded<HarnessAnswer | null>();
    let asks = 0;
    const askDeclarations = () => {
      asks += 1;
      return Queue.take(answers);
    };
    const { client } = yield* hostOfItsOwn(adapterWith(fixture, { askDeclarations }), dataFolder);
    yield* send(client, sessionId, "Now.");
    yield* untilSeen(client, () => asks === 1);
    yield* untilEnded(client, sessionId, 2);
    return { answers, asks: () => asks, client, sessionId };
  });

  it.effect("starts its Turn before any answer where Stop has the queue held", () =>
    Effect.gen(function* () {
      const { answers, asks, client, sessionId } = yield* askedForDeclarations;

      yield* client.StopTurn({ sessionId });
      const held = yield* wholeOf(client, sessionId);
      yield* send(client, sessionId, "Fresh.");
      const beforeTheAnswer = yield* untilEnded(client, sessionId, 3);
      yield* Queue.offer(answers, null);
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(waitingIn(held), { held: true, texts: ["Waits."] });
      assert.deepStrictEqual(textsIn(beforeTheAnswer), [worksOn, "Now.", "Fresh."]);
      assert.deepStrictEqual(waitingIn(beforeTheAnswer), { held: false, texts: ["Waits."] });
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", "Fresh.", "Waits."]);
      assert.strictEqual(asks(), 1);
    }),
  );

  it.effect("goes behind the queued one where that is free to go", () =>
    Effect.gen(function* () {
      const { answers, client, sessionId } = yield* askedForDeclarations;

      yield* send(client, sessionId, "Fresh.");
      const beforeTheAnswer = yield* wholeOf(client, sessionId);
      yield* Queue.offer(answers, null);
      const whole = yield* untilEnded(client, sessionId, 4);

      assert.deepStrictEqual(waitingIn(beforeTheAnswer), {
        held: false,
        texts: ["Waits.", "Fresh."],
      });
      assert.strictEqual(beforeTheAnswer.turns.length, 2);
      assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", "Waits.", "Fresh."]);
    }),
  );

  it.effect("has that wait end where another Session's Turn in the same folder declares it", () =>
    Effect.gen(function* () {
      const { asks, client, sessionId } = yield* askedForDeclarations;
      const beside = yield* newSession(client);

      yield* send(client, beside, declaresAndWorksOn);
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(textsIn(whole), [worksOn, "Now.", "Waits."]);
      assert.deepStrictEqual(endsOf(whole).slice(1), ["completed", "completed"]);
      assert.strictEqual(asks(), 1);
    }),
  );
});

describe("a Queued Message's Permission Mode", () => {
  it.effect(
    "is the one the Session is told to have as its Turn starts, not the one saved, where the Session's own Model can no longer run that",
    () =>
      Effect.gen(function* () {
        const options = [
          new HarnessOption({
            id: modelOption,
            name: null,
            values: ["a", "b"].map((id) => new OptionValue({ id, name: id })),
          }),
        ];
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(
          adapterWith(fixture, {
            permissionModes: ["askForApproval", "approveForMe"],
            askDeclarations: () =>
              Effect.succeed({
                slashCommands: [],
                declare: () => ({ options, unsupportedModes: [] }),
              }),
          }),
        );
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "approveForMe",
          picks: { model: "a" },
        });
        yield* send(client, sessionId, worksOn);
        yield* queue(client, sessionId, "On A.");
        yield* client.ChangeSessionSettings({ sessionId, picks: { model: "b" } });

        yield* Queue.offer(fixture.control, {
          _tag: "HarnessAnswered",
          answer: {
            slashCommands: [],
            declare: ({ model }) => ({
              options,
              unsupportedModes: model === "b" ? ["approveForMe"] : [],
            }),
          },
        });
        const modeTold = Effect.map(
          settingsOf(client, sessionId),
          ({ settings }) => settings.permissionMode,
        );
        yield* Effect.repeat(modeTold, { until: (mode) => mode === "askForApproval" });
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(
          whole.turns.map(({ permissionMode }) => permissionMode),
          ["approveForMe", "askForApproval"],
        );
        assert.deepStrictEqual(fixture.seen.startTurns.map(runWith), [
          { permissionMode: "askForApproval", picks: { model: "a" }, plan: false },
        ]);
      }),
  );
});

describe("the images of a Queued Message", () => {
  it.effect(
    "are kept past the day after which the Host removes unnamed ones, and handed over with it",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, host, sessionId } = yield* working();
        const images = hostImagesOf({ url: host.url, access });
        const named = yield* images.store(png);
        const unnamed = yield* images.store(png);
        const itemId = newMessageId();
        yield* client.SendMessage({
          sessionId,
          itemId,
          text: "Look.",
          images: [named.id],
          queue: true,
        });
        const fileOf = (id: string) => join(dataFolder, filesFolderName, id);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 1);

        yield* toMillis(Duration.toMillis("49 hours"));
        yield* untilSeen(client, () => !existsSync(fileOf(unnamed.id)));
        const waiting = yield* wholeOf(client, sessionId);
        yield* send(client, sessionId, "Now.");
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(
          waiting.queue.messages[0]?.images.map(({ id }) => id),
          [named.id],
        );
        assert.deepStrictEqual(
          fixture.seen.startTurns
            .find(({ message }) => message.text === "Look.")
            ?.message.images.map(({ bytes }) => [...bytes]),
          [[...png]],
        );
      }),
  );

  it.effect("are removed with their Session, whose Queued Messages all go and start no Turn", () =>
    Effect.gen(function* () {
      const { client, dataFolder, fixture, host, sessionId } = yield* working();
      const images = hostImagesOf({ url: host.url, access });
      const stored = [yield* images.store(png), yield* images.store(png)];
      for (const { id } of stored) {
        const itemId = newMessageId();
        yield* client.SendMessage({ sessionId, itemId, text: "", images: [id], queue: true });
      }

      yield* client.DeleteSession({ sessionId });
      const rowsOf = (table: "owed_work" | "queued_messages" | "stored_files") =>
        inDatabase(dataFolder, (db) => db.prepare(`SELECT * FROM ${table}`).all());
      const queuedAsItIsGone = rowsOf("queued_messages");
      yield* untilSeen(client, () => rowsOf("owed_work").length === 0);
      const left = stored.filter(({ id }) => existsSync(join(dataFolder, filesFolderName, id)));

      assert.deepStrictEqual(queuedAsItIsGone, []);
      assert.deepStrictEqual(rowsOf("stored_files"), []);
      assert.deepStrictEqual(left, []);
      assert.strictEqual(fixture.starts.length, 1);
      assert.deepStrictEqual(startedTexts(fixture), []);
    }),
  );
});

/** What came of a Session with a Queued Message while its delete is held open. */
const whileDeleting = (dataFolder: string, { starts, seen }: WarmAdapterFixture) => {
  const rowsOf = (table: "queued_messages" | "turns") =>
    inDatabase(dataFolder, (db) => db.prepare(`SELECT * FROM ${table}`).all());
  return {
    turnEnds: rowsOf("turns").map((row) => row["end_reason"]),
    queued: rowsOf("queued_messages").length,
    starts: starts.length,
    startedInTheStream: startedTexts({ seen }),
  };
};

const nothingStarted = {
  turnEnds: ["completed"],
  queued: 1,
  starts: 1,
  startedInTheStream: [],
};

describe("a Queued Message of a Session whose delete is under way", () => {
  // A message sent takes its turn behind a look for the next Queued Message under way (`Sending`).
  it.effect("starts no Turn as the running one ends", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture("1 hour");
      fixture.holdTheStop();
      const dataFolder = yield* throwawayDataFolder;
      let looksAtTheNext = 0;
      const { ask, out, session } = yield* servedRequests(fixture.module, dataFolder, {
        records: (records) => ({
          ...records,
          nextQueued: (sessionId) =>
            Effect.tap(records.nextQueued(sessionId), () =>
              Effect.sync(() => {
                looksAtTheNext += 1;
              }),
            ),
        }),
      });
      const sessionId = yield* session;
      const sends = (id: string, text: string, queued: boolean) =>
        ask(0, id, "SendMessage", { sessionId, itemId: newMessageId(), text, queue: queued });
      const howEnded = (id: string) => out.find((answer) => answer.id === id)?.how;
      yield* sends("1", worksOn, false);
      yield* until(() => fixture.starts.length === 1);
      yield* sends("2", "Next.", true);
      yield* until(() => howEnded("2") === "Success");
      yield* ask(1, "3", "DeleteSession", { requestId: newRequestId(), sessionId });
      yield* until(() => fixture.seen.inputs.includes("StopTurn"));
      const looksBefore = looksAtTheNext;

      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* until(() => looksAtTheNext > looksBefore);
      yield* sends("4", "Is it here?", false);
      yield* until(() => howEnded("4") !== undefined);
      const meanwhile = whileDeleting(dataFolder, fixture);
      const deleteEnded = howEnded("3");
      yield* TestClock.adjust("10 seconds");
      yield* until(() => howEnded("3") !== undefined);
      yield* TestClock.adjust("1 hour");
      yield* until(() => fixture.seen.open === 0);

      assert.isUndefined(deleteEnded);
      assert.strictEqual(howEnded("4"), "Failure");
      assert.deepStrictEqual(meanwhile, nothingStarted);
      assert.strictEqual(howEnded("3"), "Success");
      assert.strictEqual(looksAtTheNext, looksBefore + 1);
      assert.strictEqual(fixture.starts.length, 1);
    }),
  );

  it.effect("starts no Turn where the Host was already asking the open stream to take it", () =>
    Effect.gen(function* () {
      const asked = held();
      const fixture = warmAdapterFixture("1 hour", () => Effect.as(asked.pass, true));
      const { client, dataFolder, sessionId } = yield* working(fixture);
      yield* queue(client, sessionId, "Next.");
      yield* Queue.offer(fixture.control, "endsItsTurn");
      yield* asked.reached;
      const deletion = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
      yield* untilSeen(client, () => fixture.seen.ending === 1);

      yield* asked.letGo;
      const message = { sessionId, itemId: newMessageId(), text: "Is it here?" };
      const refused = refusalOf(yield* Effect.exit(client.SendMessage(message)));
      const meanwhile = whileDeleting(dataFolder, fixture);
      const deletionIsOpen = deletion.pollUnsafe() === undefined;
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(deletion);

      assert.isTrue(deletionIsOpen);
      assert.strictEqual(refused, "sessionNotFound");
      assert.deepStrictEqual(meanwhile, nothingStarted);
      assert.strictEqual(fixture.starts.length, 1);
    }),
  );
});

describe("the setting for what Enter does while a Turn runs", () => {
  it.effect("starts as sending into the Turn, is told to every Client and outlasts the Host", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const first = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const other = yield* connect(first.host);
      const told = yield* Queue.unbounded<string>();
      yield* other.OpenBenchSettings().pipe(
        Stream.runForEach(({ enterWhileTurnRuns }) => Queue.offer(told, enterWhileTurnRuns)),
        Effect.forkScoped,
      );
      const atFirst = yield* Queue.take(told);

      yield* first.client.ChangeBenchSettings({ enterWhileTurnRuns: "queue" });
      const changed = yield* Queue.take(told);
      yield* first.stopHost;
      const second = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const kept = yield* second.client.OpenBenchSettings().pipe(Stream.runHead);

      assert.deepStrictEqual(
        [atFirst, changed, Option.getOrThrow(kept).enterWhileTurnRuns],
        ["send", "queue", "queue"],
      );
    }),
  );
});

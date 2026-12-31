import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Exit, Fiber, Option, Queue, Stream } from "effect";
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
  modelOption,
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
  onItsWay,
  refusalOf,
  savedOf,
} from "./test-support/client-requests.ts";
import { settingsOf, untilDeclared } from "./test-support/settings.ts";
import {
  access,
  asksInItsTurn,
  asksInTheBackground,
  connect,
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

const waitingIds = ({ queue }: WholeSession) => queue.messages.map(({ id }): string => id);

const waitingIn = ({ queue: { held, messages } }: WholeSession) => ({
  held,
  texts: messages.map(({ text }) => text),
});

interface MessageInTheConversation {
  readonly id: SessionItemId;
  readonly text: string;
  readonly queuedAs: string | null;
}

const messagesIn = (whole: WholeSession): ReadonlyArray<MessageInTheConversation> =>
  whole.items.flatMap(({ content, id }) =>
    content._tag === "UserMessage" && !content.backInQueue
      ? [{ id, text: content.text, queuedAs: content.queuedAs }]
      : [],
  );

const textsIn = (whole: WholeSession) => messagesIn(whole).map(({ text }) => text);

const until = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (holds(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to stand as waited for.");
});

const itemOpen = (id: SessionItemId) => (whole: WholeSession) =>
  whole.items.some((item) => item.id === id && item.closing === null);

const turnOpen = (whole: WholeSession) => whole.turns.some((turn) => turn.end === null);

/**
 * How the Session stands once the Host is through with the messages of it that it had begun with, a
 * Queued Message it tries to take among them: a message it refuses in their order is answered only
 * then. The first refusal lets the Host hear of what was saved before, the second is behind that.
 */
const afterThoseBefore = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (const itemId of [newMessageId(), newMessageId()]) {
    const refused = yield* Effect.exit(client.SendMessage({ sessionId, itemId, text: "/clear" }));
    assert.strictEqual(refusalOf(refused), "commandHeldBack");
  }
  return yield* wholeOf(client, sessionId);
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

const startedTexts = ({ seen }: WarmAdapterFixture) =>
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
      yield* until(client, sessionId, itemOpen(requestId));

      yield* send(client, sessionId, "Next.");
      const waiting = yield* afterThoseBefore(client, sessionId);
      yield* client.AnswerRequest({ sessionId, itemId: requestId, answer: new Allow({}) });
      const whole = yield* untilEnded(client, sessionId, 2);

      assert.isFalse(turnOpen(waiting));
      assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(textsIn(whole), [asksInTheBackground, "Next."]);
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
        yield* until(client, sessionId, itemOpen(turnRequestId));

        yield* send(client, sessionId, "Next.");
        yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
        yield* until(client, sessionId, (whole) => !itemOpen(turnRequestId)(whole));
        const answered = yield* afterThoseBefore(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(waitingIn(answered).texts, ["Next."]);
        assert.deepStrictEqual(fixture.seen.sentInto, []);
        assert.deepStrictEqual(textsIn(whole), [asksInItsTurn, "Next."]);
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
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilTurns(client, sessionId, 2);
        const oneRuns = yield* afterThoseBefore(client, sessionId);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 3);
        const { settings } = yield* settingsOf(client, sessionId);

        assert.deepStrictEqual(waitingIn(oneRuns), { held: false, texts: ["Last."] });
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

      yield* queue(client, sessionId, "Next.");
      const waiting = yield* afterThoseBefore(client, sessionId);
      yield* Queue.offer(fixture.control, "endsItsTurn");
      const whole = yield* untilEnded(client, sessionId, 3);

      assert.deepStrictEqual(waitingIn(waiting), { held: false, texts: ["Next."] });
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

const queueHeld = ({ queue }: WholeSession) => queue.held;

const takesOnDefault = ({ picks }: TurnSettings) => Effect.succeed(picks["model"] === undefined);

describe("a held queue", () => {
  it.effect("is held by the user's stop, and by a restart of the Host, also after another", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId, stopHost } = yield* working();
      yield* queue(client, sessionId, "Next.");
      yield* client.StopTurn({ sessionId });
      yield* untilEnded(client, sessionId, 1);
      const stopped = yield* afterThoseBefore(client, sessionId);
      yield* stopHost;

      const again = [warmAdapterFixture(), warmAdapterFixture()];
      const seen = yield* Effect.forEach(again, (fixture) =>
        Effect.gen(function* () {
          const next = yield* hostOfItsOwn(fixture, dataFolder);
          const whole = yield* afterThoseBefore(next.client, sessionId);
          yield* next.stopHost;
          return waitingIn(whole);
        }),
      );

      const held = { held: true, texts: ["Next."] };
      assert.deepStrictEqual([waitingIn(stopped), ...seen], [held, held, held]);
      assert.deepStrictEqual(
        again.map(({ starts }) => starts.length),
        [0, 0],
      );
    }),
  );

  it.effect("is held by a restart though nothing held it before", () =>
    Effect.gen(function* () {
      const { client, dataFolder, sessionId, stopHost } = yield* working();
      yield* queue(client, sessionId, "Next.");
      const before = yield* wholeOf(client, sessionId);
      yield* stopHost;

      const next = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
      const after = yield* afterThoseBefore(next.client, sessionId);

      assert.deepStrictEqual(waitingIn(before), { held: false, texts: ["Next."] });
      assert.deepStrictEqual(endsOf(after), ["hostStopped"]);
      assert.deepStrictEqual(waitingIn(after), { held: true, texts: ["Next."] });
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
      yield* Queue.offer(answers, true);
      const whole = yield* afterThoseBefore(client, sessionId);

      assert.deepStrictEqual(endsOf(whole), ["completed"]);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Next."] });
    }),
  );

  it.effect(
    "is held by a failed Turn; a message sent then starts its Turn at once, and the held ones follow",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId } = yield* working();
        yield* queue(client, sessionId, "Next.");
        yield* Queue.offer(fixture.control, ended("failed", itsWords));
        yield* untilEnded(client, sessionId, 1);
        const failed = yield* afterThoseBefore(client, sessionId);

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
      yield* until(client, sessionId, itemOpen(turnRequestId));
      yield* client.AnswerRequest({ sessionId, itemId: turnRequestId, answer: new Allow({}) });
      yield* until(client, sessionId, (whole) => !itemOpen(turnRequestId)(whole));
      yield* send(client, sessionId, "Into the Turn.");
      yield* untilEnded(client, sessionId, 2);
      const whole = yield* afterThoseBefore(client, sessionId);

      assert.deepStrictEqual(fixture.seen.sentInto, ["Into the Turn."]);
      assert.deepStrictEqual(waitingIn(whole), { held: true, texts: ["Next."] });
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
        const held = yield* until(client, sessionId, queueHeld);
        yield* send(client, sessionId, "Now.");
        yield* untilEnded(client, sessionId, 3);
        const again = yield* until(client, sessionId, queueHeld);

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
      const waiting = yield* afterThoseBefore(client, sessionId);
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

  for (const { goesWrong, name, says, text } of [
    {
      name: "a Slash Command that DM Bench holds back by then",
      text: "/new start over",
      goesWrong: (waiting: Waiting) =>
        reports(waiting, { _tag: "SlashCommandsChanged", slashCommands: [] }),
      says: "/new is not available in DM Bench yet",
    },
    {
      name: "one whose Model cannot run in the Permission Mode the Session has by then",
      text: "On the big one.",
      goesWrong: ({ client, sessionId }: Waiting) =>
        client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" }),
      says: "can run the Permission Mode fullAccess with the message's picks",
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
      says: "does not declare the Harness Option model",
    },
    {
      name: "one whose stored image is gone",
      text: "Look.",
      goesWrong: ({ dataFolder, image }: Waiting) =>
        Effect.sync(() => rmSync(join(dataFolder, filesFolderName, image))),
      says: "The Host has no image with the id",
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
          assert.include(whole.turns[1]?.end?.message ?? "", says);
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

  it.effect("are removed with their Session", () =>
    Effect.gen(function* () {
      const { client, dataFolder, host, sessionId } = yield* working();
      const { id } = yield* hostImagesOf({ url: host.url, access }).store(png);
      const itemId = newMessageId();
      yield* client.SendMessage({ sessionId, itemId, text: "", images: [id], queue: true });

      yield* client.DeleteSession({ sessionId });

      assert.isFalse(existsSync(join(dataFolder, filesFolderName, id)));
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

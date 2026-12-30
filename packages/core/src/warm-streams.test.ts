import { assert, describe, it } from "@effect/vitest";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { hostImagesOf } from "./client/images.ts";
import type { HostClient } from "./client/connection.ts";
import type { TakingNotAnswered } from "./harness-contract.ts";
import { Allow, modelOption, SessionItemId } from "./shapes.ts";
import type { SessionId, SessionRow, WholeSession } from "./shapes.ts";
import { samePicks } from "./sending/next-turn.ts";
import { filesFolderName } from "./stored-images.ts";
import { knownOf } from "./test-support/client-requests.ts";
import { untilDeclared } from "./test-support/settings.ts";
import {
  access,
  asksInTheBackground,
  connect,
  conversation,
  dies,
  endsOf,
  holdsAndWorksOn,
  holdsOn,
  hostOfItsOwn,
  hostWith,
  isOpen,
  letsGo,
  neverRead,
  neverReadAnywhere,
  neverReadAtTheGate,
  newSession,
  requestId,
  send,
  stalls,
  stallsThenReads,
  startsATask,
  taskId,
  throwawayDataFolder,
  toMillis,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";

// A PNG's first bytes, then bytes of no meaning, as a test's image.
const png = () => {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};

/** Waits until a delete of the Session has begun: a change of its settings is refused as gone. */
const untilDeleting = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const changed = yield* Effect.exit(client.ChangeSessionSettings({ sessionId }));
    const refused = Exit.isFailure(changed) ? Cause.findErrorOption(changed.cause) : Option.none();
    if (
      Option.isSome(refused) &&
      refused.value._tag === "SettingsRefused" &&
      refused.value.reason === "sessionNotFound"
    ) {
      return;
    }
  }
  return assert.fail("No delete of the Session began.");
});

const refusalOf = (sent: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const refused = Exit.isFailure(sent) ? Cause.findErrorOption(sent.cause) : Option.none();
  return Option.isSome(refused) && "reason" in refused.value ? refused.value.reason : undefined;
};

const rowOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenList().pipe(Stream.runHead), (head): SessionRow | undefined =>
    Option.isSome(head) && head.value._tag === "WholeList"
      ? head.value.projects.flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
      : undefined,
  );

const closingOf = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((item) => item.id === id)?.closing;

/** Waits until the Session's second Turn has ended and its Background Task is closed. */
const untilStoppedWithTheTask = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if ((whole.turns[1]?.end ?? null) !== null && (closingOf(whole, taskId) ?? null) !== null) {
      return whole;
    }
  }
  return assert.fail("The stopped Turn and its Background Task did not both close.");
});

/**
 * A Session whose first Turn left a Background Task open, which holds the stream, and whose second
 * Turn runs, with the stand-in answering its stop only at `stopEnds`, and that stop handed.
 */
const stopHeldWithATask = Effect.fnUntraced(function* (
  client: HostClient,
  fixture: ReturnType<typeof warmAdapterFixture>,
) {
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, startsATask);
  yield* untilEnded(client, sessionId, 1);
  yield* send(client, sessionId, worksOn);
  yield* untilTurns(client, sessionId, 2);
  fixture.holdTheStop();
  yield* client.StopTurn({ sessionId });
  yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTurn"));
  return sessionId;
});

const untilRequestIs = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  closing: "completed" | null,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    const found = whole.items.find((item) => item.id === requestId);
    if (found !== undefined && found.closing === closing) {
      return;
    }
  }
  return assert.fail("The Harness Request did not come to the state awaited.");
});

describe("a Session's stream between its Turns", () => {
  it.effect(
    "a second Turn is answered on the stream the first opened: the Harness Adapter opened one stream",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);

        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        const afterTheFirst = fixture.seen.open;
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(afterTheFirst, 1);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Hello again."]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a change of what the Session is set to ends no stream, and a Harness Adapter that says its stream takes every Turn has the next Turn on it, asked and started with what the Session is set to now, its picks among it",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* untilDeclared(client, sessionId);
        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "askForApproval",
          picks: { [modelOption]: "big" },
        });
        const endingAtTheChange = fixture.seen.ending;
        yield* send(client, sessionId, "Hello again.");
        yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(endingAtTheChange, 0);
        assert.deepStrictEqual(fixture.seen.asked, [
          { permissionMode: "askForApproval", plan: false, picks: { [modelOption]: "big" } },
        ]);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.ending, 0);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Hello again."]);
        assert.deepStrictEqual(
          fixture.seen.startTurns.map(({ permissionMode, picks }) => ({ permissionMode, picks })),
          [{ permissionMode: "askForApproval", picks: { [modelOption]: "big" } }],
        );
      }),
  );

  it.effect(
    "a change the stream cannot take, as its Harness Adapter says, ends no stream until the next message, which is answered on a new stream that resumes once the old one has ended",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture("2 seconds", (next) =>
          Effect.succeed(next.permissionMode === "fullAccess"),
        );
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const endingAtTheChange = fixture.seen.ending;
        yield* send(client, sessionId, "Hello again.");
        yield* untilSeen(client, () => fixture.seen.ending === 1);
        const openedWhileEnding = fixture.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(endingAtTheChange, 0);
        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(fixture.starts[1]?.permissionMode, "askForApproval");
        assert.strictEqual(fixture.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a Harness Adapter that says its stream takes no changed pick has the next Turn after a changed Model on a new stream, started with the pick and resuming once the old one has ended",
    () =>
      Effect.gen(function* () {
        const harness = warmAdapterFixture(Duration.zero, (next) =>
          Effect.succeed(samePicks(next.picks, harness.starts.at(-1)?.picks ?? {})),
        );
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "big" } });
        const endingAtTheChange = harness.seen.ending;
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(endingAtTheChange, 0);
        assert.deepStrictEqual(harness.seen.asked, [
          { permissionMode: "fullAccess", plan: false, picks: { [modelOption]: "big" } },
        ]);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(harness.seen.inputs, []);
        assert.deepStrictEqual(
          harness.starts.map((start) => start.picks),
          [{}, { [modelOption]: "big" }],
        );
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a stop of a running Turn in another Session is not held up while a message waits for its stream's answer",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const asking = yield* newSession(client);
        const other = yield* newSession(client);
        yield* send(client, asking, "Hello.");
        yield* untilEnded(client, asking, 1);
        yield* send(client, other, worksOn);
        yield* untilTurns(client, other, 1);

        const sending = yield* Effect.forkChild(send(client, asking, "Hello again."));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* client.StopTurn({ sessionId: other });
        const stopped = yield* untilEnded(client, other, 1);
        const stillAsking = sending.pollUnsafe() === undefined;
        yield* stopHost;

        assert.deepStrictEqual(endsOf(stopped), ["interrupted"]);
        assert.isTrue(stillAsking);
      }),
  );

  it.effect(
    "the Host's stop is not held up by a message that waits for its stream's answer, and that message is not saved",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () => Effect.never);
        const dataFolder = yield* throwawayDataFolder;
        const { client, run } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const before = yield* Clock.currentTimeMillis;
        yield* Effect.forkChild(Effect.exit(send(client, sessionId, "Hello again.")));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* Scope.close(run, Exit.void);
        const clockAtTheStop = yield* Clock.currentTimeMillis;
        const again = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(again.client, sessionId);
        yield* again.stopHost;

        assert.strictEqual(clockAtTheStop, before);
        assert.strictEqual(fixture.seen.open, 0);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(
          whole.items.flatMap((item) =>
            item.content._tag === "UserMessage" ? [item.content.text] : [],
          ),
          ["Hello."],
        );
      }),
  );

  it.effect(
    "a delete of the Session is not held up by a message that waits for its stream's answer, which is then refused",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const before = yield* Clock.currentTimeMillis;
        const sending = yield* Effect.forkChild(
          Effect.exit(send(client, sessionId, "Hello again.")),
        );
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* client.DeleteSession({ sessionId });
        const sent = yield* Fiber.join(sending);
        const clockAtTheDelete = yield* Clock.currentTimeMillis;
        yield* stopHost;

        assert.strictEqual(refusalOf(sent), "sessionNotFound");
        assert.strictEqual(clockAtTheDelete, before);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a delete of a Session with stored images is not held up by a message with an image that waits for its stream's answer",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () => Effect.never);
        const { client, host, stopHost } = yield* hostOfItsOwn(fixture);
        const images = hostImagesOf({ url: host.url, access });
        const asking = yield* newSession(client);
        const deleted = yield* newSession(client);
        yield* send(client, asking, "Hello.");
        yield* untilEnded(client, asking, 1);
        const kept = yield* images.store(png());
        yield* client.SendMessage({
          sessionId: deleted,
          itemId: SessionItemId.make(randomUUID()),
          text: "Look.",
          images: [kept.id],
        });
        yield* untilEnded(client, deleted, 1);

        const withImage = yield* images.store(png());
        const sending = yield* Effect.forkChild(
          client.SendMessage({
            sessionId: asking,
            itemId: SessionItemId.make(randomUUID()),
            text: "And this.",
            images: [withImage.id],
          }),
        );
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* client.DeleteSession({ sessionId: deleted });
        const stillAsking = sending.pollUnsafe() === undefined;
        yield* stopHost;

        assert.isTrue(stillAsking);
      }),
  );

  it.effect(
    "a message whose image is removed while its stream is asked is refused, and nothing is saved",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture(Duration.zero, () => Queue.take(answers));
        const dataFolder = yield* throwawayDataFolder;
        const { client, host, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const image = yield* hostImagesOf({ url: host.url, access }).store(png());
        const itemId = SessionItemId.make(randomUUID());
        const sending = yield* Effect.forkChild(
          Effect.exit(client.SendMessage({ sessionId, itemId, text: "Look.", images: [image.id] })),
        );
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        rmSync(join(dataFolder, filesFolderName, image.id));
        yield* Queue.offer(answers, true);
        const sent = yield* Fiber.join(sending);
        const whole = yield* wholeOf(client, sessionId);
        yield* stopHost;

        assert.strictEqual(refusalOf(sent), "imageNotFound");
        assert.isUndefined(whole.items.find((item) => item.id === itemId));
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(fixture.seen.inputs, []);
      }),
  );

  it.effect(
    "a message whose stream's answer outlasts the limit in a part it cannot be interrupted in is given up at the limit",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () =>
          Effect.as(Effect.uninterruptible(Effect.sleep("1 minute")), true),
        );
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        const clockAtTheAnswer = yield* Clock.currentTimeMillis;
        yield* stopHost;

        assert.isBelow(clockAtTheAnswer, 60_000);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "settings changed while the stream is asked are asked again, as often as they change, and a stream that says yes to each keeps the Turn",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        for (const [asked, permissionMode] of [
          [1, "askForApproval"],
          [2, "fullAccess"],
          [3, "askForApproval"],
        ] as const) {
          yield* untilSeen(client, () => fixture.seen.asked.length === asked);
          yield* client.ChangeSessionSettings({ sessionId, permissionMode });
          yield* Queue.offer(answers, true);
        }
        yield* untilSeen(client, () => fixture.seen.asked.length === 4);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(sending);
        yield* untilEnded(client, sessionId, 2);
        const { ending, opened } = fixture.seen;
        yield* stopHost;

        assert.deepStrictEqual(
          fixture.seen.asked.map(({ permissionMode }) => permissionMode),
          ["fullAccess", "askForApproval", "fullAccess", "askForApproval"],
        );
        assert.strictEqual(opened, 1);
        assert.strictEqual(ending, 0);
        assert.deepStrictEqual(
          fixture.seen.startTurns.map(({ permissionMode }) => permissionMode),
          ["askForApproval"],
        );
      }),
  );

  it.effect(
    "a message whose stream started a Turn by itself while it was asked goes into that Turn",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* Queue.offer(fixture.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(answers, true);
        const itemId = yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
        assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
        assert.deepStrictEqual(fixture.seen.inputs, ["SendMessage"]);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "an answer given before a Turn the stream started by itself ran and ended is old, and the stream is asked again",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* Queue.offer(fixture.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(fixture.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 2);
        yield* Queue.offer(answers, true);
        yield* untilSeen(client, () => fixture.seen.asked.length === 2);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "completed"]);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Hello again."]);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a stream that ends by itself while it is asked is followed by a new one, which takes the message",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        yield* Queue.offer(fixture.control, "ends");
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.starts[1]?.message.text, "Hello again.");
      }),
  );

  it.effect("a message whose sender went away while its stream was asked is not saved", () =>
    Effect.gen(function* () {
      const givenUp = yield* Deferred.make<void>();
      const fixture = warmAdapterFixture(Duration.zero, () =>
        Effect.onInterrupt(Effect.never, () => Deferred.succeed(givenUp, undefined)),
      );
      const { client, stopHost } = yield* hostOfItsOwn(fixture);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);

      const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
      yield* untilSeen(client, () => fixture.seen.asked.length === 1);
      yield* Fiber.interrupt(sending);
      yield* Deferred.await(givenUp);
      for (let asked = 0; asked < 100; asked += 1) {
        yield* client.DescribeHost();
      }
      const whole = yield* wholeOf(client, sessionId);
      const clockAtTheEnd = yield* Clock.currentTimeMillis;
      yield* stopHost;

      assert.strictEqual(whole.turns.length, 1);
      assert.strictEqual(clockAtTheEnd, 0);
      assert.deepStrictEqual(fixture.seen.inputs, []);
      assert.strictEqual(fixture.seen.asked.length, 1);
    }),
  );

  it.effect(
    "a second message of the Session waits while the first asks its stream, and both are taken in their order",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const fixture = warmAdapterFixture(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const first = yield* Effect.forkChild(send(client, sessionId, worksOn));
        yield* untilSeen(client, () => fixture.seen.asked.length === 1);
        const second = yield* Effect.forkChild(send(client, sessionId, "Second."));
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        const whileTheFirstAsks = yield* wholeOf(client, sessionId);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(whileTheFirstAsks.turns.length, 1);
        assert.strictEqual(fixture.seen.asked.length, 1);
        assert.deepStrictEqual(
          whole.items.flatMap((item) =>
            item.content._tag === "UserMessage" ? [item.content.text] : [],
          ),
          ["Hello.", worksOn, "Second."],
        );
        assert.deepStrictEqual(fixture.seen.inputs, [`StartTurn ${worksOn}`, "SendMessage"]);
      }),
  );

  for (const [how, answer] of [
    ["gives no answer within its limit", Effect.never],
    [
      "fails to answer",
      Effect.fail<TakingNotAnswered>({ _tag: "TakingNotAnswered", message: "No answer." }),
    ],
  ] as const) {
    it.effect(
      `a Harness Adapter that ${how} whether its stream takes the next Turn has the Turn on a new stream`,
      () =>
        Effect.gen(function* () {
          const fixture = warmAdapterFixture(Duration.zero, () => answer);
          const client = yield* connect(yield* hostWith(fixture));
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, "Hello.");
          yield* untilEnded(client, sessionId, 1);

          const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
          yield* untilSeen(client, () => fixture.seen.asked.length === 1);
          yield* TestClock.adjust("5 seconds");
          yield* Fiber.join(sending);
          const whole = yield* untilEnded(client, sessionId, 2);

          assert.strictEqual(fixture.seen.opened, 2);
          assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        }),
    );
  }

  it.effect(
    "a stream whose Turn ended a second after the Host's start is still open at the sweep after 30 minutes and ended by 35, and a message after that opens a new one that resumes the Harness Conversation at its end",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* TestClock.adjust("1 second");
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("30 minutes");
        const atThirty = yield* isOpen(client, fixture);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isTrue(atThirty);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.deepStrictEqual(fixture.starts[1]?.resume, {
          conversationId: conversation,
          resumeAt: null,
        });
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a sweep that finds a stream's last work exactly 30 minutes back ends it, as Orca's does",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* toMillis(Duration.toMillis(Duration.minutes(30)) - 1);
        const justBefore = yield* isOpen(client, fixture);
        yield* TestClock.adjust("1 millis");
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(justBefore);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Turn runs on it, and its idle time counts anew from the Turn's end",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileRunning = yield* isOpen(client, fixture);
        yield* send(client, sessionId, "And that.");
        yield* untilEnded(client, sessionId, 1);
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, fixture);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(whileRunning);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Harness Request waits, with no Turn running and nothing held, and its idle time counts anew from the answer",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInTheBackground);
        yield* untilEnded(client, sessionId, 1);
        yield* untilRequestIs(client, sessionId, null);

        yield* TestClock.adjust("42 minutes");
        const whileAsking = yield* isOpen(client, fixture);
        yield* client.AnswerRequest({ sessionId, itemId: requestId, answer: new Allow({}) });
        yield* untilRequestIs(client, sessionId, "completed");
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, fixture);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(whileAsking);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a held stream, as while a Background Task is open, is not ended for being idle, and its idle time counts anew from when it is no longer held",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, holdsOn);
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileHeld = yield* isOpen(client, fixture);
        yield* send(client, sessionId, letsGo);
        yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, fixture);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.isTrue(whileHeld);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a stopped Turn ends the stream it ran on, held or not, and the next message opens a new one that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const stopped = yield* newSession(client);
        yield* send(client, stopped, worksOn);
        yield* untilTurns(client, stopped, 1);
        yield* client.StopTurn({ sessionId: stopped });
        yield* untilEnded(client, stopped, 1);
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* send(client, stopped, "Hello.");
        const afterTheStop = yield* untilEnded(client, stopped, 2);

        const held = yield* newSession(client);
        yield* send(client, held, holdsOn);
        yield* untilEnded(client, held, 1);
        yield* send(client, held, worksOn);
        yield* untilTurns(client, held, 2);
        yield* client.StopTurn({ sessionId: held });
        const heldAfterTheStop = yield* untilEnded(client, held, 2);
        yield* untilSeen(client, () => fixture.seen.open === 1);
        const endedAfterTheStop = fixture.seen.ending;
        yield* send(client, held, "Hello.");
        const heldAfterTheNext = yield* untilEnded(client, held, 3);

        assert.deepStrictEqual(endsOf(afterTheStop), ["interrupted", "completed"]);
        assert.deepStrictEqual(endsOf(heldAfterTheStop), ["completed", "interrupted"]);
        assert.strictEqual(endedAfterTheStop, 2);
        assert.deepStrictEqual(endsOf(heldAfterTheNext), ["completed", "interrupted", "completed"]);
        assert.strictEqual(fixture.seen.opened, 4);
        assert.strictEqual(fixture.starts.at(-1)?.resume?.conversationId, conversation);
      }),
  );

  it.effect(
    "a stream still held as its stopped Turn ends ends with that Turn, with no wait for its hold or its idle time",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* TestClock.adjust("1 second");
        yield* send(client, sessionId, holdsAndWorksOn);
        yield* untilTurns(client, sessionId, 1);

        yield* client.StopTurn({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 1);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
        assert.deepStrictEqual(fixture.seen.inputs, ["StopTurn"]);
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a stop of a Turn while a Background Task and its subagent's Harness Request are open closes them as interrupted with the Turn, before the stream's end is done: the row says idle at once, and a message sent then is taken and waits for that end",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture("1 second");
        const { client, stopHost } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(fixture.control, "asks");
        yield* untilRequestIs(client, sessionId, null);

        yield* client.StopTurn({ sessionId });
        const stopped = yield* untilStoppedWithTheTask(client, sessionId);
        const row = yield* rowOf(client, sessionId);
        const endingAtTheStop = { ending: fixture.seen.ending, open: fixture.seen.open };
        const sent = yield* Effect.exit(send(client, sessionId, "Hello again."));
        const openedWhileEnding = fixture.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.deepStrictEqual(endsOf(stopped), ["completed", "interrupted"]);
        assert.strictEqual(closingOf(stopped, taskId), "interrupted");
        assert.strictEqual(closingOf(stopped, requestId), "interrupted");
        assert.strictEqual(row?.state, "idle");
        assert.deepStrictEqual(endingAtTheStop, { ending: 1, open: 1 });
        assert.isTrue(Exit.isSuccess(sent));
        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
        assert.strictEqual(closingOf(whole, taskId), "interrupted");
      }),
  );

  it.effect(
    "a delete while the user's stop of a Turn on a stream a Background Task holds is answered ends that stream once the stop is, and removes the Session",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* stopHeldWithATask(client, fixture);

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        const openWhileDeleting = fixture.seen.open;
        yield* Queue.offer(fixture.control, "stopEnds");
        yield* Fiber.join(deleting);

        assert.strictEqual(openWhileDeleting, 1);
        assert.strictEqual(fixture.seen.open, 0);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Work on.", "StopTurn"]);
        assert.isUndefined(yield* rowOf(client, sessionId));
      }),
  );

  it.effect(
    "the Host's stop while the user's stop of a Turn on a stream a Background Task holds is answered ends that stream, and leaves the task to the next start, which closes it as cancelled",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const first = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* stopHeldWithATask(first.client, fixture);

        const stopping = yield* Effect.forkChild(first.stopHost);
        for (let step = 0; fixture.seen.ending === 0 && step < 1000; step += 1) {
          yield* Effect.yieldNow;
        }
        const endingBeforeTheStopEnds = fixture.seen.ending;
        yield* Queue.offer(fixture.control, "stopEnds");
        yield* Fiber.join(stopping);
        const openAfterTheStop = fixture.seen.open;
        const next = yield* hostOfItsOwn(warmAdapterFixture(), dataFolder);
        const whole = yield* wholeOf(next.client, sessionId);
        yield* next.stopHost;

        assert.strictEqual(endingBeforeTheStopEnds, 1);
        assert.strictEqual(openAfterTheStop, 0);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(closingOf(whole, taskId), "cancelled");
        assert.deepStrictEqual(endsOf(whole), ["completed", "hostStopped"]);
      }),
  );

  it.effect(
    "a stream its Harness Adapter ends while no Turn runs is followed by a new one at the next message, which resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, dies);
        yield* untilEnded(client, sessionId, 1);
        yield* untilSeen(client, () => fixture.seen.open === 0);

        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect("a delete and the Host's stop each end an idle stream", () =>
    Effect.gen(function* () {
      const fixture = warmAdapterFixture();
      const { client, stopHost } = yield* hostOfItsOwn(fixture);
      const deleted = yield* newSession(client);
      const left = yield* newSession(client);
      yield* send(client, deleted, "Hello.");
      yield* untilEnded(client, deleted, 1);
      yield* send(client, left, "Hello.");
      yield* untilEnded(client, left, 1);
      const openBefore = fixture.seen.open;

      yield* client.DeleteSession({ sessionId: deleted });
      const afterTheDelete = fixture.seen.open;
      yield* stopHost;

      assert.strictEqual(openBefore, 2);
      assert.strictEqual(afterTheDelete, 1);
      assert.strictEqual(fixture.seen.open, 0);
    }),
  );
});

describe("a message handed to a stream whose Harness never read it", () => {
  it.effect(
    "is handed once more, to a new stream that resumes, and answered there, where the Harness Adapter reports it never read; one that new stream never reads either ends its Turn as failed",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const handedAgain = yield* send(client, sessionId, neverRead);
        const answeredOnce = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => fixture.seen.open === 1);
        const openedThen = fixture.seen.opened;
        const again = fixture.starts[1];
        yield* send(client, sessionId, neverReadAnywhere);
        const failed = yield* untilEnded(client, sessionId, 3);

        assert.strictEqual(openedThen, 2);
        assert.deepStrictEqual(again?.message.id, handedAgain);
        assert.strictEqual(again?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(answeredOnce), ["completed", "completed"]);
        assert.deepStrictEqual(
          answeredOnce.items
            .filter((item) => item.content._tag === "UserMessage")
            .map((item) => item.id),
          [answeredOnce.items[0]?.id, handedAgain],
        );
        assert.deepStrictEqual(endsOf(failed), ["completed", "completed", "failed"]);
        assert.strictEqual(fixture.seen.opened, 3);
        assert.deepStrictEqual(fixture.starts[2]?.message.id, failed.items.at(-1)?.id);
      }),
  );

  it.effect(
    "is handed once more when the stream ended before its Harness Adapter took it from the stream, with no report of the adapter's",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stalls);
        yield* untilEnded(client, sessionId, 1);

        const handed = yield* send(client, sessionId, "Hello again.");
        yield* client.DescribeHost();
        const takenByThen = [...fixture.seen.inputs];
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(takenByThen, []);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.starts[1]?.message.id, handed);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "takes a further message sent into its Turn meanwhile to the new stream as well, where it is answered",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => fixture.seen.inputs.length === 1);

        const further = yield* send(client, sessionId, "And this.");
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        const message = whole.items.find((item) => item.id === further);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.deepStrictEqual(fixture.seen.inputs.slice(1), ["SendMessage"]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
        assert.strictEqual(message?.closing, "completed");
      }),
  );

  it.effect(
    "is not handed over once the user stopped its Turn, which ends as interrupted together with the Background Task and its subagent's Harness Request still open on its stream, so a message sent as soon as the end is seen is taken, on a new stream",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsATask);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => fixture.seen.inputs.length === 1);
        yield* Queue.offer(fixture.control, "asks");
        yield* untilRequestIs(client, sessionId, null);

        yield* client.StopTurn({ sessionId });
        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);
        const sent = yield* Effect.exit(send(client, sessionId, "Hello again."));
        const after = yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
        assert.strictEqual(closingOf(whole, taskId), "interrupted");
        assert.strictEqual(closingOf(whole, requestId), "interrupted");
        assert.isTrue(Exit.isSuccess(sent));
        assert.deepStrictEqual(endsOf(after), ["completed", "interrupted", "completed"]);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a stream that ends by itself after the user stopped a Turn whose message the Harness took ends that Turn as failed and closes the Background Task with it as interrupted",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* stopHeldWithATask(client, fixture);

        yield* Queue.offer(fixture.control, "ends");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
        assert.strictEqual(closingOf(whole, taskId), "interrupted");
      }),
  );

  it.effect(
    "is not handed over once a delete of its Session began, which removes the Session with no stream left",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => fixture.seen.inputs.length === 1);

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        yield* fixture.openTheGate;
        yield* Fiber.join(deleting);

        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.open, 0);
      }),
  );

  it.effect(
    "is not handed over once the Host stops, also when the Harness Adapter reports it never read during the stop, which leaves no stream open",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const { client, run } = yield* hostOfItsOwn(fixture);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => fixture.seen.inputs.length === 1);

        // Halfway into the time the Host's stop gives its streams to end.
        const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
        for (let step = 0; step < 30; step += 1) {
          yield* TestClock.adjust("100 millis");
        }
        yield* fixture.openTheGate;
        while (stopping.pollUnsafe() === undefined) {
          yield* TestClock.adjust("100 millis");
        }

        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.open, 0);
      }),
  );

  it.effect(
    "takes a further message queued behind it, before the Harness Adapter took either, to the new stream, where it is answered",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stallsThenReads);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverRead);
        const further = yield* send(client, sessionId, "And this.");

        yield* fixture.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        const message = whole.items.find((item) => item.id === further);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Never read.", "SendMessage"]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
        assert.strictEqual(message?.closing, "completed");
      }),
  );
});

describe("a message, a stop, a delete and the idle sweep around a Turn's start", () => {
  // Just before the sweep at 35 minutes, which ends a stream whose Turn ended a second after the
  // Host's start, where each stream's end takes a second.
  const atTheSweep = Effect.fnUntraced(function* () {
    const fixture = warmAdapterFixture("1 second");
    const dataFolder = yield* throwawayDataFolder;
    const { client, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
    const sessionId = yield* newSession(client);
    yield* TestClock.adjust("1 second");
    yield* send(client, sessionId, "Hello.");
    yield* untilEnded(client, sessionId, 1);
    yield* toMillis(Duration.toMillis(Duration.minutes(35)) - 1);
    const sweepEndsIt = Effect.andThen(
      TestClock.adjust("1 millis"),
      untilSeen(client, () => fixture.seen.ending === 1),
    );
    return { fixture, client, dataFolder, sessionId, stopHost, sweepEndsIt };
  });

  it.effect(
    "a message just before the sweep runs on the open stream, which the sweep then keeps",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* TestClock.adjust("1 second");
        const openAfterTheSweep = yield* isOpen(client, fixture);
        const endingAfterTheSweep = fixture.seen.ending;
        yield* stopHost;

        assert.isTrue(openAfterTheSweep);
        assert.strictEqual(endingAfterTheSweep, 0);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a message once the sweep began to end the stream opens a new one only once the old one has ended",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost, sweepEndsIt } = yield* atTheSweep();

        yield* sweepEndsIt;
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = fixture.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a stop just after a message on the open stream ends that Turn and the stream, and a message then waits for the stream's end",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => fixture.seen.ending === 1);
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = fixture.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message right after a stopped Turn's end, while the stream is ending, opens a new stream once the old one has ended",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);
        yield* send(client, sessionId, "Hello again.");
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Work on.", "StopTurn"]);
        assert.strictEqual(fixture.seen.opened, 2);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message and a stop once the sweep began to end the stream stop the Turn waiting for it, whose message is handed to nothing, and no two streams are open",
    () =>
      Effect.gen(function* () {
        const { client, dataFolder, fixture, sessionId, stopHost, sweepEndsIt } =
          yield* atTheSweep();

        yield* sweepEndsIt;
        const stopped = yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("2 seconds");
        yield* untilSeen(client, () => fixture.seen.open === 0);
        yield* stopHost;

        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
        assert.deepStrictEqual(
          fixture.starts.map(({ message }) => message.text),
          ["Hello."],
        );
        assert.deepStrictEqual(fixture.seen.inputs, []);
        assert.strictEqual(knownOf(dataFolder, stopped), "never handed over");
      }),
  );

  it.effect(
    "a delete once the sweep began to end the stream waits for its end, and a message after the delete began is refused",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost, sweepEndsIt } = yield* atTheSweep();

        yield* sweepEndsIt;
        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        const refused = refusalOf(yield* Effect.exit(send(client, sessionId, "Still there?")));
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(deleting);
        yield* stopHost;

        assert.strictEqual(refused, "sessionNotFound");
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.open, 0);
        assert.strictEqual(fixture.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a delete just after a message on the open stream, before the sweep, stops that Turn and ends the stream, and the sweep finds none",
    () =>
      Effect.gen(function* () {
        const { client, fixture, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(deleting);
        yield* TestClock.adjust("5 minutes");
        yield* stopHost;

        assert.deepStrictEqual(fixture.seen.inputs, ["StartTurn Work on.", "StopTurn"]);
        assert.strictEqual(fixture.seen.opened, 1);
        assert.strictEqual(fixture.seen.open, 0);
        assert.strictEqual(fixture.seen.mostOpen, 1);
      }),
  );
});

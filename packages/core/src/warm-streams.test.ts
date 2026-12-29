import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Redacted,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import { Allow, AnswerText, HarnessRequest, Permission, SessionItemId } from "./shapes.ts";
import type { SessionId, TurnEndReason, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

/** Its Turn runs until it is stopped or a message is sent into it. */
const worksOn = "Work on.";
/** Its Turn asks, and ends once the request is answered. */
const asks = "Ask.";
/** Its Turn's end leaves the stream held. */
const holdsOn = "Hold on.";
/** Its Turn's end leaves the stream no longer held. */
const letsGo = "Let go.";
/** The Harness Adapter ends its stream after the Turn's end, as when the Harness stopped. */
const dies = "Die.";
/** Handed by `StartTurn`, the Harness Adapter reports it never read and ends its stream. */
const neverRead = "Never read.";
/** Never read by any stream, also as the message a stream opens with. */
const neverReadAnywhere = "Never read anywhere.";

const conversation = "the-conversation";

const ended = (reason: TurnEndReason): HarnessReport => ({
  _tag: "TurnEnded",
  reason,
  message: null,
  stopReason: null,
  usage: null,
});

const taken = (id: SessionItemId): HarnessReport => ({ _tag: "MessageTaken", id, rawId: null });

const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  taken(message.id),
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: message.text }),
    closing: "completed",
  },
  { _tag: "ResumePositionMoved", conversationId: conversation, position: randomUUID() },
  ended("completed"),
];

const requestId = SessionItemId.make("5b0c1e7a-3f4d-4e2a-9c8b-7a6d5e4f3a2b");

const request = (answer: Allow | null): HarnessReport => ({
  _tag: "ItemReported",
  id: requestId,
  rawId: null,
  subagent: null,
  content: new HarnessRequest({
    request: new Permission({
      tool: "Write",
      asked: "a.txt",
      toolCall: SessionItemId.make(randomUUID()),
      sentence: null,
      reason: null,
      blockedPath: null,
      answer,
    }),
  }),
  closing: answer === null ? null : "completed",
});

interface Step {
  readonly reports: ReadonlyArray<HarnessReport>;
  readonly ends: boolean;
}

const stepOf = (message: TurnStart["message"]): Step => {
  switch (message.text) {
    case worksOn:
      return { reports: [taken(message.id)], ends: false };
    case asks:
      return { reports: [taken(message.id), request(null)], ends: false };
    case holdsOn:
      return { reports: [{ _tag: "StreamHeld", held: true }, ...answered(message)], ends: false };
    case letsGo:
      return { reports: [{ _tag: "StreamHeld", held: false }, ...answered(message)], ends: false };
    case dies:
      return { reports: answered(message), ends: true };
    case neverReadAnywhere:
      return { reports: [{ _tag: "MessageNeverRead", id: message.id }], ends: true };
    default:
      return { reports: answered(message), ends: false };
  }
};

/**
 * A Harness Adapter whose stream stays open after its Turns, as every one does, and that notes how
 * many streams it opened and how many were open at once; with `endingTakes`, a stream's end takes
 * that long, as a process that takes a while to stop.
 */
const warmHarness = (endingTakes: Duration.Input = Duration.zero) => {
  const seen = { opened: 0, open: 0, mostOpen: 0, inputs: new Array<string>() };
  const starts: Array<TurnStart> = [];
  const afterTheStart = (input: StreamInput): Step => {
    seen.inputs.push(input._tag === "StartTurn" ? `StartTurn ${input.message.text}` : input._tag);
    switch (input._tag) {
      case "StartTurn":
        return input.message.text === neverRead
          ? { reports: [{ _tag: "MessageNeverRead", id: input.message.id }], ends: true }
          : stepOf(input.message);
      case "SendMessage":
        return { reports: [taken(input.message.id), ended("completed")], ends: false };
      case "StopTurn":
        return { reports: [ended("interrupted")], ends: false };
      case "AnswerRequest":
        return { reports: [request(new Allow({})), ended("completed")], ends: false };
      default:
        return { reports: [], ends: false };
    }
  };
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      seen.opened += 1;
      seen.open += 1;
      seen.mostOpen = Math.max(seen.mostOpen, seen.open);
      starts.push(start);
      return Stream.make(stepOf(start.message)).pipe(
        Stream.concat(inputs.pipe(Stream.map(afterTheStart))),
        Stream.takeUntil((step) => step.ends),
        Stream.flatMap((step) => Stream.fromIterable(step.reports)),
        Stream.ensuring(
          Effect.andThen(
            Effect.sleep(endingTakes),
            Effect.sync(() => {
              seen.open -= 1;
            }),
          ),
        ),
      );
    });
  return {
    seen,
    starts,
    module: {
      id: "warm",
      harnessAdapter: () => ({
        name: "A Harness whose stream stays",
        capabilities: ["messageWhileTurnRuns"] as const,
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: false,
        askDeclarations: () => Effect.succeed(null),
        runTurn,
      }),
    },
  };
};

type Harness = ReturnType<typeof warmHarness>;

const hostWith = (harness: Harness) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-warm-test-" });
    return yield* startHost({ dataFolder, port: 0, access, modules: [harness.module] });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const untilEnded = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null)) {
      return whole;
    }
  }
  return assert.fail(`The Session did not hold ${turns} ended Turns.`);
});

const untilTurns = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    if ((yield* wholeOf(client, sessionId)).turns.length === turns) {
      return;
    }
  }
  return assert.fail(`The Session did not hold ${turns} Turns.`);
});

const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

const newSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** The clock up to `millis` after the Host's start, where the Host started at 0. */
const toMillis = (millis: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => TestClock.adjust(millis - now));

// The Host's stop waits for its streams on Effect's clock, which a stream's end with `endingTakes`
// needs moved.
const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
});

const isOpen = (client: HostClient, harness: Harness) =>
  Effect.as(client.DescribeHost(), harness.seen.open === 1);

const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason ?? null);

describe("a Session's stream between its Turns", () => {
  it.effect(
    "a second Turn is answered on the stream the first opened: the Harness Adapter opened one stream",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);

        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        const afterTheFirst = harness.seen.open;
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(afterTheFirst, 1);
        assert.strictEqual(harness.seen.opened, 1);
        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Hello again."]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a stream whose Turn ended is still open after 30 minutes and ended by 35, and a message after that opens a new one that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("30 minutes");
        const atThirty = yield* isOpen(client, harness);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isTrue(atThirty);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.isString(harness.starts[1]?.resume?.resumeAt);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Turn runs on it, and its idle time counts anew from the Turn's end",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileRunning = yield* isOpen(client, harness);
        yield* send(client, sessionId, "And that.");
        yield* untilEnded(client, sessionId, 1);
        yield* TestClock.adjust("30 minutes");
        const thirtyAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileRunning);
        assert.isTrue(thirtyAfter);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Harness Request waits, and its idle time counts anew from the answer",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asks);
        yield* untilSeen(client, () => harness.seen.opened === 1);
        yield* untilTurns(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileAsking = yield* isOpen(client, harness);
        yield* client.AnswerRequest({ sessionId, itemId: requestId, answer: new Allow({}) });
        yield* untilEnded(client, sessionId, 1);
        yield* TestClock.adjust("30 minutes");
        const thirtyAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileAsking);
        assert.isTrue(thirtyAfter);
      }),
  );

  it.effect(
    "a held stream, as while a Background Task is open, is not ended for being idle, and its idle time counts anew from when it is no longer held",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, holdsOn);
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileHeld = yield* isOpen(client, harness);
        yield* send(client, sessionId, letsGo);
        yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("30 minutes");
        const thirtyAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileHeld);
        assert.isTrue(thirtyAfter);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a stopped Turn ends the stream it ran on, and the next message opens a new one; on a held stream it does not",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const stopped = yield* newSession(client);
        yield* send(client, stopped, worksOn);
        yield* untilTurns(client, stopped, 1);
        yield* client.StopTurn({ sessionId: stopped });
        yield* untilEnded(client, stopped, 1);
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* send(client, stopped, "Hello.");
        const afterTheStop = yield* untilEnded(client, stopped, 2);

        const held = yield* newSession(client);
        yield* send(client, held, holdsOn);
        yield* untilEnded(client, held, 1);
        yield* send(client, held, worksOn);
        yield* untilTurns(client, held, 2);
        yield* client.StopTurn({ sessionId: held });
        const heldAfterTheStop = yield* untilEnded(client, held, 2);
        const openAfterTheStop = harness.seen.open;

        assert.deepStrictEqual(endsOf(afterTheStop), ["interrupted", "completed"]);
        assert.deepStrictEqual(endsOf(heldAfterTheStop), ["completed", "interrupted"]);
        assert.strictEqual(openAfterTheStop, 2);
        assert.strictEqual(harness.seen.opened, 3);
      }),
  );

  it.effect(
    "a stream its Harness Adapter ends while no Turn runs is followed by a new one at the next message, which resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, dies);
        yield* untilEnded(client, sessionId, 1);
        yield* untilSeen(client, () => harness.seen.open === 0);

        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a message handed to a stream whose Harness Adapter reports it never read is handed once more, to a new stream that resumes, and answered there; one that new stream never reads either ends its Turn as failed",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const handedAgain = yield* send(client, sessionId, neverRead);
        const answeredOnce = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.seen.open === 1);
        const openedThen = harness.seen.opened;
        const again = harness.starts[1];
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
        assert.strictEqual(harness.seen.opened, 3);
        assert.deepStrictEqual(harness.starts[2]?.message.id, failed.items.at(-1)?.id);
      }),
  );

  it.effect("a delete and the Host's stop each end an idle stream", () =>
    Effect.gen(function* () {
      const harness = warmHarness();
      const run = yield* Scope.make();
      const client = yield* connect(yield* hostWith(harness).pipe(Scope.provide(run)));
      const deleted = yield* newSession(client);
      const left = yield* newSession(client);
      yield* send(client, deleted, "Hello.");
      yield* untilEnded(client, deleted, 1);
      yield* send(client, left, "Hello.");
      yield* untilEnded(client, left, 1);
      const openBefore = harness.seen.open;

      yield* client.DeleteSession({ sessionId: deleted });
      const afterTheDelete = harness.seen.open;
      yield* Scope.close(run, Exit.void);

      assert.strictEqual(openBefore, 2);
      assert.strictEqual(afterTheDelete, 1);
      assert.strictEqual(harness.seen.open, 0);
    }),
  );
});

describe("a message, a stop, a delete and the idle sweep around a Turn's start", () => {
  // Just before the sweep at 35 minutes, which ends a stream whose Turn ended at the Host's start.
  const atTheSweep = Effect.fnUntraced(function* () {
    const harness = warmHarness("1 second");
    const run = yield* Scope.make();
    const client = yield* connect(yield* hostWith(harness).pipe(Scope.provide(run)));
    const sessionId = yield* newSession(client);
    yield* send(client, sessionId, "Hello.");
    yield* untilEnded(client, sessionId, 1);
    yield* toMillis(Duration.toMillis(Duration.minutes(35)) - 1);
    return { harness, client, sessionId, stopHost: stopHostMovingClock(run) };
  });

  it.effect(
    "a message just before the sweep runs on the open stream, which the sweep then keeps",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* TestClock.adjust("1 second");
        const openAfterTheSweep = yield* isOpen(client, harness);
        yield* stopHost;

        assert.isTrue(openAfterTheSweep);
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a message just after the sweep ended the stream opens a new one only once the old one has ended",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* TestClock.adjust("1 millis");
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = harness.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a stop just after a message on the open stream ends that Turn and the stream, and a message then waits for the stream's end",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = harness.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message and a stop after the sweep ended the stream stop the Turn waiting for it, and no two streams are open",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* TestClock.adjust("1 millis");
        yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("2 seconds");
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* stopHost;

        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
      }),
  );

  it.effect.each(["before", "after"] as const)(
    "a delete just %s the sweep ended the stream, with a message on its way, leaves no stream and never two",
    (when) =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        if (when === "after") {
          yield* TestClock.adjust("1 millis");
        }
        const sending = yield* Effect.forkChild(Effect.exit(send(client, sessionId, worksOn)));
        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* TestClock.adjust("1 millis");
        for (let step = 0; deleting.pollUnsafe() === undefined && step < 100; step += 1) {
          yield* TestClock.adjust("500 millis");
          yield* client.DescribeHost();
        }
        yield* Fiber.join(deleting);
        yield* Fiber.join(sending);
        const afterIt = yield* Effect.exit(send(client, sessionId, "Hello again."));
        yield* stopHost;

        assert.strictEqual(harness.seen.open, 0);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.isTrue(Exit.isFailure(afterIt));
      }),
  );
});

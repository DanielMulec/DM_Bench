import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Duration, Effect, Exit, FileSystem, Option, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import { AnswerText, SessionItemId } from "./shapes.ts";
import type { IdleTime, SessionId, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  { _tag: "MessageTaken", id: message.id, rawId: null },
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: message.text }),
    closing: "completed",
  },
  { _tag: "ResumePositionMoved", conversationId: "the-conversation", position: randomUUID() },
  { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage: null },
];

/**
 * A Harness Adapter whose stream stays open after its Turns, as every one does, and answers each
 * message; it notes how many streams it has open.
 */
const warmHarness = () => {
  const seen = { open: 0 };
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      seen.open += 1;
      return Stream.fromIterable(answered(start.message)).pipe(
        Stream.concat(
          inputs.pipe(
            Stream.flatMap((input) =>
              input._tag === "StartTurn"
                ? Stream.fromIterable(answered(input.message))
                : Stream.empty,
            ),
          ),
        ),
        Stream.ensuring(
          Effect.sync(() => {
            seen.open -= 1;
          }),
        ),
      );
    });
  return {
    seen,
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

// The connection's pings and its time limits run on real time, as they do in the Window, so
// that moving the test clock on does not time the connection out.
const connect = (url: string) => TestClock.withLive(connectToHost({ url, access }));

// The Host's stop waits for its streams on Effect's clock.
const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
});

/** A Host closed by the test, or at the test's end, moving the clock while it stops, and a Client. */
const hostOfItsOwn = Effect.fnUntraced(function* (harness: Harness) {
  const run = yield* Scope.make();
  const stopHost = stopHostMovingClock(run);
  yield* Effect.addFinalizer(() => stopHost);
  const dataFolder = yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeTempDirectoryScoped({ prefix: "dm-bench-idle-time-test-" }),
  ).pipe(Effect.provide(NodeFileSystem.layer));
  const host = yield* startHost({ dataFolder, port: 0, access, modules: [harness.module] }).pipe(
    Scope.provide(run),
  );
  return { client: yield* connect(host.url), stopHost };
});

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const untilEnded = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === 1 && whole.turns[0]?.end !== null) {
      return;
    }
  }
  return assert.fail("The Session's Turn did not end.");
});

const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

/**
 * A new Session whose first Turn ended a second after the Host's start, or now when that is past,
 * its stream left open.
 */
const idleSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  yield* toMinutes(0, 1);
  yield* client.SendMessage({
    sessionId: id,
    itemId: SessionItemId.make(randomUUID()),
    text: "Hi",
  });
  yield* untilEnded(client, id);
  return id;
});

/**
 * The clock up to `minutes` and `seconds` after the Host's start, where the Host started at 0, or
 * left where it is once past that.
 */
const toMinutes = (minutes: number, seconds = 0) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    TestClock.adjust(
      Math.max(
        0,
        Duration.toMillis(Duration.sum(Duration.minutes(minutes), Duration.seconds(seconds))) - now,
      ),
    ),
  );

const isOpen = (client: HostClient, harness: Harness) =>
  Effect.map(client.DescribeHost(), () => harness.seen.open === 1);

const setTo = (client: HostClient, idleTime: IdleTime) => client.ChangeBenchSettings({ idleTime });

describe("the idle time", () => {
  it.effect(
    "set to 15 minutes, keeps an idle stream at the look after 15 minutes and ends it at the look after 20",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client } = yield* hostOfItsOwn(harness);
        yield* setTo(client, 15);
        yield* idleSession(client);

        yield* toMinutes(15);
        const atFifteen = yield* isOpen(client, harness);
        yield* toMinutes(20);
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(atFifteen);
      }),
  );

  it.effect(
    "set to never, keeps an idle stream after a day, and a delete and the Host's stop still end one",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        yield* setTo(client, null);
        const deleted = yield* idleSession(client);

        yield* toMinutes(24 * 60 + 5);
        const afterADay = yield* isOpen(client, harness);
        yield* client.DeleteSession({ sessionId: deleted });
        const afterTheDelete = harness.seen.open;
        yield* idleSession(client);
        yield* toMinutes(24 * 60 + 40);
        const beforeTheStop = yield* isOpen(client, harness);
        yield* stopHost;

        assert.isTrue(afterADay);
        assert.strictEqual(afterTheDelete, 0);
        assert.isTrue(beforeTheStop);
        assert.strictEqual(harness.seen.open, 0);
      }),
    // A day on the test clock wakes an open stream every 400 milliseconds.
    { timeout: 30_000 },
  );

  it.effect(
    "set shorter while a stream is idle, ends it at the next look at which the new time has passed",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client } = yield* hostOfItsOwn(harness);
        yield* idleSession(client);

        yield* toMinutes(16);
        yield* setTo(client, 15);
        yield* toMinutes(19, 59);
        const justBefore = yield* isOpen(client, harness);
        yield* toMinutes(20);
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(justBefore);
      }),
  );

  it.effect(
    "set longer while a stream is idle, keeps it past the old time until the look at which the new one has passed",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client } = yield* hostOfItsOwn(harness);
        yield* idleSession(client);

        yield* toMinutes(2);
        yield* setTo(client, 60);
        yield* toMinutes(35);
        const pastTheOldTime = yield* isOpen(client, harness);
        yield* toMinutes(60);
        const atSixty = yield* isOpen(client, harness);
        yield* toMinutes(65);
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(pastTheOldTime);
        assert.isTrue(atSixty);
      }),
  );

  it.effect(
    "set to never while a stream is idle, keeps it; a time set afterwards ends it at the next look at which that time has passed since its last work",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client } = yield* hostOfItsOwn(harness);
        yield* idleSession(client);

        yield* toMinutes(1);
        yield* setTo(client, null);
        yield* toMinutes(35);
        const pastThirty = yield* isOpen(client, harness);
        yield* toMinutes(36);
        yield* setTo(client, 15);
        yield* toMinutes(39, 59);
        const beforeTheNextLook = yield* isOpen(client, harness);
        yield* toMinutes(40);
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(pastThirty);
        assert.isTrue(beforeTheNextLook);
      }),
  );
});

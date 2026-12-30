import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { HostModule, RunningHost } from "@dm-bench/core/host";
import { Allow, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, recordedSettings, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import { withAdapter, withoutTrust } from "./test-support/adapters.ts";
import { stoppingAtTheNextMessage } from "./test-support/stopping.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const secondTurn = "second-turn";
const [first = "", second = ""] = recordedMessages(secondTurn);
const permissionAllowed = "permission-allowed";
const backgroundCommand = "background-command-finished";

const isOut = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;

const fortyMinutes = 40 * 60 * 1000;

/**
 * The first Turn of the recording, whose command in the background then runs 40 minutes more and
 * ends with no Turn after it, of the user's or of Claude Code's own.
 */
const aCommandOfFortyMinutes: PlaybackOptions = {
  edit: (lines) => {
    const second = lines.flatMap((line, at) => ("in" in line ? [at] : []))[1] ?? lines.length;
    const ends = lines.findIndex((line) => isOut(line, "task_updated"));
    const left = lines.findIndex(
      (line, at) => at > ends && isOut(line, "background_tasks_changed"),
    );
    return [
      ...lines.slice(0, second),
      ...lines
        .slice(ends, left + 1)
        .map((line) => ("t" in line ? { ...line, t: line.t + fortyMinutes } : line)),
    ];
  },
};

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-warm-harness-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (
  dataFolder: string,
  sdk: AgentSdk,
  change: (module: HostModule) => HostModule = (module) => module,
) =>
  startHost({
    dataFolder,
    port: 0,
    access,
    modules: [change(withoutTrust(claudeCodeAdapter({ sdk })))],
  });

// The connection's pings and time limits run on real time, as they do in the Window.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const startSession = (client: HostClient, played = secondTurn) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(played);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** At most a minute of the clock, in steps of 100 milliseconds. */
const playUntil = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (whole: WholeSession) => boolean,
) {
  for (let step = 0; step <= 600; step += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (until(whole)) {
      return whole;
    }
    yield* TestClock.adjust("100 millis");
  }
  return assert.fail("The Session did not come to the state awaited.");
});

const turnsEnded = (count: number) => (whole: WholeSession) =>
  whole.turns.length === count && whole.turns.every((turn) => turn.end !== null);

const answersOf = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "AnswerText" ? [item.content.text] : []));

const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason ?? null);

/** Each query's start, as the Harness Adapter handed it its options. */
const startsNoted = (sdk: AgentSdk) => {
  const resumed: Array<string | null> = [];
  const noted: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.andThen(
        Effect.sync(() => resumed.push(params.options.resume ?? null)),
        sdk.query(params),
      ),
  };
  return { sdk: noted, resumed };
};

/**
 * Holds each `StartTurn` between DM Bench, which noted it as handed over, and the Harness Adapter,
 * which has not begun it, as Effect's run loop may, which lets other fibers run after any step once
 * a fiber took 2,048 without a wait (`MaxOpsBeforeYield`): `held` is done once one is there, and it
 * goes on when `goOn` is.
 */
const startsHeldOnTheirWay =
  (held: Deferred.Deferred<void>, goOn: Deferred.Deferred<void>) =>
  (module: HostModule): HostModule =>
    withAdapter(module, (adapter) => ({
      ...adapter,
      runTurn: (start, inputs) =>
        adapter.runTurn(
          start,
          Stream.tap(inputs, (input) =>
            input._tag === "StartTurn"
              ? Effect.andThen(Deferred.succeed(held, undefined), Deferred.await(goOn))
              : Effect.void,
          ),
        ),
    }));

describe("Claude Code's process between the Turns of a Session", () => {
  it.effect(
    "a second Turn is answered by the query of the first: the stand-in below the Harness Adapter was started once, and its query stays after the Turn",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(secondTurn);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);

        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));
        const afterTheFirst = playback.queries();
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterTheFirst, { started: 1, ended: 0 });
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(answersOf(whole), ["ok", "teapot"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a query whose Turn ended is still running after 30 minutes and ended by 35, and a message after that is answered by a new query that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(secondTurn);
        const watched = startsNoted(playback);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, watched.sdk));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        const afterTheFirst = yield* playUntil(client, sessionId, turnsEnded(1));

        yield* TestClock.adjust("30 minutes");
        yield* client.DescribeHost();
        const atThirty = playback.queries();
        yield* TestClock.adjust("5 minutes");
        yield* client.DescribeHost();
        const atThirtyFive = playback.queries();
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(atThirty, { started: 1, ended: 0 });
        assert.deepStrictEqual(atThirtyFive, { started: 1, ended: 1 });
        assert.deepStrictEqual(watched.resumed, [
          null,
          afterTheFirst.turns[0]?.conversation.conversationId ?? "",
        ]);
        assert.deepStrictEqual(answersOf(whole), ["ok", "teapot"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a query whose Turn waits for an answer to a Harness Request is not ended for being idle, and its idle time counts anew from the answer",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(permissionAllowed);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, permissionAllowed);
        const [message = ""] = recordedMessages(permissionAllowed);
        yield* send(client, sessionId, message);
        const waiting = yield* playUntil(client, sessionId, (whole) =>
          whole.items.some(
            (item) => item.content._tag === "HarnessRequest" && item.closing === null,
          ),
        );
        const request = waiting.items.find((item) => item.content._tag === "HarnessRequest");

        yield* TestClock.adjust("42 minutes");
        yield* client.DescribeHost();
        const whileWaiting = playback.queries();
        yield* client.AnswerRequest({
          sessionId,
          itemId: request?.id ?? SessionItemId.make(randomUUID()),
          answer: new Allow({}),
        });
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* TestClock.adjust("30 minutes");
        yield* client.DescribeHost();
        const thirtyAfter = playback.queries();
        yield* TestClock.adjust("5 minutes");
        yield* client.DescribeHost();

        assert.deepStrictEqual(whileWaiting, { started: 1, ended: 0 });
        assert.deepStrictEqual(thirtyAfter, { started: 1, ended: 0 });
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 1 });
      }),
  );

  it.effect(
    "a query with a Background Task open is not ended for being idle, and its idle time counts anew from when the task has ended and the wait for Claude Code's own Turn is over",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(backgroundCommand, aCommandOfFortyMinutes);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, backgroundCommand);
        const [startsTheCommand = ""] = recordedMessages(backgroundCommand);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* TestClock.adjust("38 minutes");
        yield* client.DescribeHost();
        const whileTheTaskRuns = playback.queries();
        yield* TestClock.adjust("2 minutes");
        const ended = yield* playUntil(client, sessionId, (whole) =>
          whole.items.some(
            (item) => item.content._tag === "BackgroundTask" && item.closing === "completed",
          ),
        );
        yield* TestClock.adjust("11 seconds");
        yield* TestClock.adjust("29 minutes");
        yield* client.DescribeHost();
        const twentyNineAfter = playback.queries();
        yield* TestClock.adjust("6 minutes");
        yield* client.DescribeHost();

        assert.deepStrictEqual(whileTheTaskRuns, { started: 1, ended: 0 });
        assert.strictEqual(ended.turns.length, 1);
        assert.deepStrictEqual(twentyNineAfter, { started: 1, ended: 0 });
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 1 });
      }),
  );

  it.effect(
    "a query that ends by itself while no Turn runs ends the stream, and the next message is answered by a new query that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const ending: PlaybackOptions = { endsAtItsEnd: true };
        const playback = replayRecording(secondTurn, ending);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* client.DescribeHost();
        const afterItsEnd = playback.queries();

        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterItsEnd, { started: 1, ended: 1 });
        assert.strictEqual(playback.queries().started, 2);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(answersOf(whole), ["ok", "teapot"]);
      }),
  );

  it.effect(
    "a message handed to a query that ended without reading it is answered once, by a new query that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const stops = yield* Deferred.make<void>();
        const playback = replayRecording(secondTurn);
        const stopping = stoppingAtTheNextMessage(playback, stops, false);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, stopping.sdk));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        const handed = yield* send(client, sessionId, second);
        yield* client.DescribeHost();
        yield* Deferred.succeed(stops, undefined);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(playback.queries().started, 2);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(answersOf(whole), ["ok", "teapot"]);
        const message = whole.items.find((item) => item.id === handed);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
        assert.strictEqual(message?.rawId, handed);
      }),
  );

  it.effect(
    "a message on its way to the Harness Adapter as the query ends is answered once, by a new query that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const stops = yield* Deferred.make<void>();
        const held = yield* Deferred.make<void>();
        const goOn = yield* Deferred.make<void>();
        const playback = replayRecording(secondTurn);
        const stopping = stoppingAtTheNextMessage(playback, stops, false);
        const host = yield* hostOn(
          yield* throwawayDataFolder,
          stopping.sdk,
          startsHeldOnTheirWay(held, goOn),
        );
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        const handed = yield* send(client, sessionId, second);
        yield* Deferred.await(held);
        yield* Deferred.succeed(stops, undefined);
        for (let asked = 0; playback.queries().ended === 0 && asked < 1000; asked += 1) {
          yield* client.DescribeHost();
        }
        const queriesAtTheGate = playback.queries();
        yield* Deferred.succeed(goOn, undefined);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(queriesAtTheGate, { started: 1, ended: 1 });
        assert.strictEqual(playback.queries().started, 2);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(answersOf(whole), ["ok", "teapot"]);
        const message = whole.items.find((item) => item.id === handed);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
      }),
  );

  it.effect(
    "a message that a query which then ended may have read is not handed over again, and its Turn ends as failed",
    () =>
      Effect.gen(function* () {
        const stops = yield* Deferred.make<void>();
        const playback = replayRecording(secondTurn);
        const stopping = stoppingAtTheNextMessage(playback, stops, true);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, stopping.sdk));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* send(client, sessionId, second);
        for (let asked = 0; !stopping.read.second && asked < 1000; asked += 1) {
          yield* client.DescribeHost();
        }
        yield* Deferred.succeed(stops, undefined);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(stopping.read.second);
        assert.strictEqual(playback.queries().started, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "failed"]);
      }),
  );
});

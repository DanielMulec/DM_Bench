/**
 * Session Items of the Claude Code Harness Adapter behind the Host's connection: thinking, a
 * tool call that a stop cut short, and a tool call asked nothing. A real Host on a throwaway
 * Data Folder, asked as a Client asks, with a recording of the real Claude Code played where
 * the Agent SDK would deliver its messages. Time passes on the test clock only, apart from the
 * connection's own pings and time limits.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { Allow, Approve, SessionItemId } from "@dm-bench/core/shapes";
import type { RequestAnswer, SessionId, SessionItem, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import type { QueryParams } from "./agent-sdk.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const summarizedThinking = "summarized-thinking";
const messageNotTaken = "message-not-taken";
const planWithoutPlan = "plan-without-plan";

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-claude-code-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [claudeCodeAdapter({ sdk })] });

// The connection's pings and its time limits run on real time, as they do in the Window, so
// that moving the test clock on does not time the connection out.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

// The number of the Session's newest saved change, as the Host has it now.
const newestNumber = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? numberOf(head.value) : -1)),
  );

/** A Client that follows a Session and is asked for what it received up to a number. */
const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const upTo = (number: number) =>
    Effect.gen(function* () {
      while (updates.length === 0 || numberOf(updates.at(-1) ?? updates[0]!) < number) {
        updates.push(yield* Queue.take(received));
      }
      return [...updates];
    });
  return { upTo };
});

type Follower = Effect.Success<ReturnType<typeof follow>>;

/** The Session Items as the updates so far tell them, by id, in the order they were first told. */
const itemsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.items).map((item) => [item.id, item]));

// Whether every Turn of the Session, as the updates so far tell it, has ended.
const allEnded = (updates: ReadonlyArray<SessionUpdate>) => {
  const turns = new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn]));
  return turns.size > 0 && [...turns.values()].every((turn) => turn.end !== null);
};

// Whether a tool call is running, as the updates so far tell it.
const toolRunning = (received: ReadonlyArray<SessionUpdate>) =>
  [...itemsIn(received).values()].some(
    (item) => item.content._tag === "ToolCall" && item.closing === null,
  );

/**
 * Moves the clock in steps of 100 milliseconds until every Turn has ended or `until` holds,
 * and answers each Harness Request as soon as it is open with the answer `answer` gives it.
 */
const playToTheEnd = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  follower: Follower,
  options: {
    readonly until?: (received: ReadonlyArray<SessionUpdate>) => boolean;
    readonly answer?: (request: SessionItem) => RequestAnswer;
  } = {},
) {
  const answered = new Set<string>();
  let received = yield* follower.upTo(yield* newestNumber(client, sessionId));
  const answerOpen = Effect.fnUntraced(function* () {
    const open = [...itemsIn(received).values()].filter(
      (item) => item.content._tag === "HarnessRequest" && item.closing === null,
    );
    for (const request of options.answer === undefined ? [] : open) {
      if (!answered.has(request.id) && options.answer !== undefined) {
        answered.add(request.id);
        yield* client.AnswerRequest({
          sessionId,
          itemId: request.id,
          answer: options.answer(request),
        });
      }
    }
  });
  yield* answerOpen();
  while (!allEnded(received) && !(options.until?.(received) ?? false)) {
    yield* TestClock.adjust("100 millis");
    received = yield* follower.upTo(yield* newestNumber(client, sessionId));
    yield* answerOpen();
  }
});

// A Session in the Project for the folder, set to the mode the recording was made in.
const startSession = (client: HostClient, recording: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(recording);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenSession({ sessionId }).pipe(Stream.runHead), Option.getOrThrow);

/** Plays the recording's first message in a new Session; the Session as saved at the end. */
const playedSession = Effect.fnUntraced(function* (
  client: HostClient,
  recording: string,
  answer?: (request: SessionItem) => RequestAnswer,
) {
  const sessionId = yield* startSession(client, recording);
  const follower = yield* follow(client, sessionId);
  yield* send(client, sessionId, recordedMessages(recording)[0] ?? "");
  yield* playToTheEnd(client, sessionId, follower, answer === undefined ? {} : { answer });
  return yield* wholeOf(client, sessionId);
});

// An Agent SDK that notes the params of each query it starts.
const notingQueries = (sdk: AgentSdk) => {
  const asked: Array<QueryParams> = [];
  const noting: AgentSdk = {
    startUp: sdk.startUp,
    queryOnce: sdk.queryOnce,
    renameSession: sdk.renameSession,
    readTitle: sdk.readTitle,
    query: (params) => {
      asked.push(params);
      return sdk.query(params);
    },
  };
  return { sdk: noting, asked };
};

const toolCallOf = (items: ReadonlyArray<SessionItem>, tool: string) =>
  items.find((item) => item.content._tag === "ToolCall" && item.content.tool === tool);

describe("Session Items of the Claude Code Harness Adapter", () => {
  it.effect(
    "starts Claude Code with its thinking summarized, and saves the summarized text as the Thinking Session Item",
    () =>
      Effect.gen(function* () {
        const noting = notingQueries(replayRecording(summarizedThinking));
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, noting.sdk));

        const whole = yield* playedSession(client, summarizedThinking);

        const recordedThinking = readRecording(summarizedThinking).flatMap((entry) =>
          "out" in entry && entry.out.type === "assistant"
            ? entry.out.message.content.flatMap((block) =>
                block.type === "thinking" ? [block.thinking] : [],
              )
            : [],
        );
        const thinking = whole.items.filter((item) => item.content._tag === "Thinking");
        assert.strictEqual(recordedThinking.length, 1);
        assert.isAbove(recordedThinking[0]?.trim().length ?? 0, 0);
        assert.deepStrictEqual(
          thinking.map((item) => [
            item.content._tag === "Thinking" ? item.content.text : undefined,
            item.closing,
          ]),
          [[recordedThinking[0], "completed"]],
        );
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.deepStrictEqual(
          noting.asked.map(({ options }) => options.extraArgs?.["thinking-display"]),
          ["summarized"],
        );
        // Only the display: the thinking itself stays as the user set it.
        assert.deepStrictEqual(
          noting.asked.map(({ options }) => options.thinking),
          [undefined],
        );
      }),
  );

  it.effect(
    "a tool call that runs when the user stops the Turn closes as interrupted, though Claude Code answers it with an error result",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, replayRecording(messageNotTaken)),
        );
        const [first = "", second = ""] = recordedMessages(messageNotTaken);
        const sessionId = yield* startSession(client, messageNotTaken);
        const follower = yield* follow(client, sessionId);
        yield* send(client, sessionId, first);
        yield* playToTheEnd(client, sessionId, follower, { until: toolRunning });
        // The recording took a second message while the tool ran, before the stop.
        yield* send(client, sessionId, second);

        yield* client.StopTurn({ sessionId });
        yield* playToTheEnd(client, sessionId, follower);
        const whole = yield* wholeOf(client, sessionId);

        const bash = toolCallOf(whole.items, "Bash");
        assert.strictEqual(whole.turns[0]?.end?.reason, "interrupted");
        assert.strictEqual(bash?.closing, "interrupted");
        assert.include(
          bash?.content._tag === "ToolCall" ? (bash.content.result ?? "") : "",
          "this call was stopped while running",
        );
      }),
  );

  it.effect("a tool call whose input has no entries shows nothing it was asked", () =>
    Effect.gen(function* () {
      const client = yield* connect(
        yield* hostOn(yield* throwawayDataFolder, replayRecording(planWithoutPlan)),
      );

      const whole = yield* playedSession(client, planWithoutPlan, (request) =>
        request.content._tag === "HarnessRequest" && request.content.request._tag === "PlanApproval"
          ? new Approve({})
          : new Allow({}),
      );

      const enter = toolCallOf(whole.items, "EnterPlanMode");
      assert.strictEqual(enter?.content._tag === "ToolCall" ? enter.content.asked : undefined, "");
      assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
    }),
  );
});

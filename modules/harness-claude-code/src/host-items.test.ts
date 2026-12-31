import type { HostClient } from "@dm-bench/core/client";
import { Allow, Approve } from "@dm-bench/core/shapes";
import type { RequestAnswer, SessionId, SessionItem, SessionUpdate } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { AgentSdk } from "./host.ts";
import type { QueryParams } from "./agent-sdk.ts";
import { readRecording, recordedMessages, replayRecording } from "./recordings.ts";
import {
  connect,
  hostOn,
  noting,
  send,
  startSession,
  throwawayDataFolder,
  untilStill,
  wholeOf,
} from "./test-support/next-message.ts";
import { allEnded, follow, itemsIn, newestNumber } from "./test-support/followed-sessions.ts";

const summarizedThinking = "summarized-thinking";
const messageNotTaken = "message-not-taken";
const planWithoutPlan = "plan-without-plan";

type Follower = Effect.Success<ReturnType<typeof follow>>;

const toolRunning = (received: ReadonlyArray<SessionUpdate>) =>
  [...itemsIn(received).values()].some(
    (item) => item.content._tag === "ToolCall" && item.closing === null,
  );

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
  let received = yield* follower.waitUntilAtLeast(yield* newestNumber(client, sessionId));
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
    received = yield* follower.waitUntilAtLeast(yield* newestNumber(client, sessionId));
    yield* answerOpen();
  }
});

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
        const played = noting(messageNotTaken);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const [first = "", second = ""] = recordedMessages(messageNotTaken);
        const sessionId = yield* startSession(client, messageNotTaken);
        const follower = yield* follow(client, sessionId);
        yield* send(client, sessionId, first);
        yield* playToTheEnd(client, sessionId, follower, { until: toolRunning });
        // The recording took a second message while the tool ran, before the stop.
        yield* send(client, sessionId, second);
        yield* untilStill(client, sessionId, () => played.handedIn.length === 2);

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

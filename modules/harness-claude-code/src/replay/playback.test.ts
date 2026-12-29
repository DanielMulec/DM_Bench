import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { AgentQuery } from "../agent-sdk.ts";
import { recordedMessages, replayRecording } from "../recordings.ts";
import type { PlaybackOptions } from "./playback.ts";

const stoppedTurn = "stopped-turn";
const [first = ""] = recordedMessages(stoppedTurn);

async function* firstMessage(): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: first }, parent_tool_use_id: null };
}

/** The first query of `stopped-turn` with a setting of the Model recorded just before its interrupt. */
const modelRecordedBeforeTheInterrupt: PlaybackOptions = {
  edit: (lines, query) => {
    const at = lines.findIndex((line) => "call" in line && line.call === "interrupt");
    const interrupt = lines[at];
    return query !== 0 || interrupt === undefined || !("t" in interrupt)
      ? lines
      : [
          ...lines.slice(0, at),
          { t: interrupt.t, call: { setModel: "sonnet" } },
          ...lines.slice(at),
        ];
  },
};

/** Plays the first query of `stopped-turn`, made the calls of `calls` as it starts. */
const played = (
  playback: PlaybackOptions,
  calls: (running: AgentQuery) => Effect.Effect<void, unknown>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* replayRecording(stoppedTurn, playback).query({
        prompt: firstMessage(),
        options: { permissionMode: "default" },
      });
      const messages = yield* Effect.forkChild(Effect.exit(Stream.runCollect(running.messages)));
      yield* calls(running);
      yield* TestClock.adjust("1 minute");
      return yield* Fiber.join(messages);
    }),
  );

describe("the playback of a recording, and the calls that set a Model or an effort level", () => {
  it.effect(
    "a Model and an effort level set where the recording set none leave its recorded interrupt to play",
    () =>
      Effect.gen(function* () {
        const exit = yield* played({}, (running) =>
          Effect.andThen(
            Effect.andThen(
              running.setModel("sonnet"),
              running.applyFlagSettings({ effortLevel: "low" }),
            ),
            running.interrupt,
          ),
        );

        assert.isTrue(Exit.isSuccess(exit));
        assert.isTrue(
          Exit.isSuccess(exit) && exit.value.some((message) => message.type === "result"),
        );
      }),
  );

  it.effect("a Model the recording set plays where it was made", () =>
    Effect.gen(function* () {
      const exit = yield* played(modelRecordedBeforeTheInterrupt, (running) =>
        Effect.andThen(running.setModel("sonnet"), running.interrupt),
      );

      assert.isTrue(Exit.isSuccess(exit));
    }),
  );

  it.effect("another Model than the recording set fails the playback in its words", () =>
    Effect.gen(function* () {
      const exit = yield* played(modelRecordedBeforeTheInterrupt, (running) =>
        Effect.andThen(running.setModel("opus"), running.interrupt),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(Exit.isFailure(exit) ? exit.cause : ""),
        'The recording took the call {"setModel":"sonnet"} and was made {"setModel":"opus"}.',
      );
    }),
  );
});

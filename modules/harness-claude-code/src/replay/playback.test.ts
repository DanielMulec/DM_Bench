import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { AgentQuery } from "../agent-sdk.ts";
import { readRecording, recordedMessages, replayRecording } from "../recordings.ts";
import { titlePromptOf } from "../title-call.ts";
import type { SettingCall, TitleCall } from "./format.ts";
import type { PlaybackOptions } from "./playback.ts";
import { recordedForPlayback, recordedOf, titleCallFor, titleCallOf } from "./recorded.ts";

const stoppedTurn = "stopped-turn";
const [first = "", second = ""] = recordedMessages(stoppedTurn);

const userMessage = (content: string): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
});

/** The recording's first message, then its second once `secondSent` settles, when given. */
async function* handedIn(secondSent?: Promise<void>): AsyncGenerator<SDKUserMessage> {
  yield userMessage(first);
  if (secondSent !== undefined) {
    await secondSent;
    yield userMessage(second);
  }
}

/** `stopped-turn` with `recorded` as a call just before its interrupt. */
const recordedBeforeTheInterrupt = (recorded: SettingCall): PlaybackOptions => ({
  edit: (lines, query) => {
    const at = lines.findIndex((line) => "call" in line && line.call === "interrupt");
    const interrupt = lines[at];
    return query !== 0 || interrupt === undefined || !("t" in interrupt)
      ? lines
      : [...lines.slice(0, at), { t: interrupt.t, call: recorded }, ...lines.slice(at)];
  },
});

const modelRecordedBeforeTheInterrupt = recordedBeforeTheInterrupt({ setModel: "sonnet" });

/** `stopped-turn` with a setting of the Model recorded first in the query that resumes its first. */
const modelRecordedAsTheSecondTurnBegins: PlaybackOptions = {
  edit: (lines, query) =>
    query === 1 ? [{ t: 0, call: { setModel: "sonnet" } }, ...lines] : lines,
};

/**
 * Plays `stopped-turn` on one query, made the calls of `calls` as it starts; with `secondSent`, its
 * second message is handed in once that settles.
 */
const played = (
  playback: PlaybackOptions,
  calls: (running: AgentQuery) => Effect.Effect<void, unknown>,
  secondSent?: Promise<void>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const running = yield* replayRecording(stoppedTurn, playback).query({
        prompt: handedIn(secondSent),
        options: { permissionMode: "default", model: "default" },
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

  it.effect(
    "a Model set where the recording set an effort level is taken at once, and the effort level then plays where it was made",
    () =>
      Effect.gen(function* () {
        const exit = yield* played(
          recordedBeforeTheInterrupt({ applyFlagSettings: { effortLevel: "low" } }),
          (running) =>
            Effect.andThen(
              Effect.andThen(
                running.setModel("sonnet"),
                running.applyFlagSettings({ effortLevel: "low" }),
              ),
              running.interrupt,
            ),
        );

        assert.isTrue(Exit.isSuccess(exit));
      }),
  );

  it.effect(
    "a Model the recording set as the query that resumes it begins plays there, made before the next message",
    () =>
      Effect.gen(function* () {
        const { promise: secondSent, resolve: sendTheSecond } = Promise.withResolvers<void>();
        const exit = yield* played(
          modelRecordedAsTheSecondTurnBegins,
          (running) =>
            Effect.andThen(
              Effect.andThen(running.interrupt, TestClock.adjust("1 minute")),
              Effect.andThen(
                running.setModel("sonnet"),
                Effect.sync(() => sendTheSecond()),
              ),
            ),
          secondSent,
        );

        assert.isTrue(Exit.isSuccess(exit));
        assert.strictEqual(
          Exit.isSuccess(exit)
            ? exit.value.filter((message) => message.type === "result").length
            : 0,
          2,
        );
      }),
  );
});

const startedOn = (model: string | undefined) =>
  Effect.scoped(
    Effect.exit(
      replayRecording(stoppedTurn).query({
        prompt: handedIn(),
        options: { permissionMode: "default", ...(model === undefined ? null : { model }) },
      }),
    ),
  );

const titleOptions = {
  systemPrompt: "Name it.",
  model: "haiku",
  tools: [],
  persistSession: false,
};

const recordedTitle = (prompt: string, framed: boolean): TitleCall => ({
  prompt,
  systemPrompt: titleOptions.systemPrompt,
  model: titleOptions.model,
  tools: titleOptions.tools,
  persistSession: titleOptions.persistSession,
  ...(framed ? { framed: true } : null),
});

/** Whether a recording holding that one title call plays a call handed `prompt`. */
const playsFor = (recorded: TitleCall, prompt: string) =>
  Exit.isSuccess(
    Effect.runSyncExit(
      titleCallFor(
        "by-hand",
        recordedForPlayback([{ titleCall: recorded }]).titleCalls,
        titleCallOf({ prompt, options: titleOptions }),
        0,
      ),
    ),
  );

describe("the playback of a recording made before a query on Default named its Model, and before a title call framed its message (#88)", () => {
  it.effect(
    "a recorded query started with no Model plays for a query handed Claude Code's `default`, and for no query handed no Model or another",
    () =>
      Effect.gen(function* () {
        const onDefault = yield* startedOn("default");
        const withNone = yield* startedOn(undefined);
        const onAnother = yield* startedOn("sonnet");

        assert.isTrue(Exit.isSuccess(onDefault));
        for (const exit of [withNone, onAnother]) {
          assert.include(
            String(Exit.isFailure(exit) ? exit.cause : ""),
            "The recording stopped-turn has no query that resumes",
          );
        }
      }),
  );

  it.effect(
    "a recorded title call asked the bare message plays for a call that frames it, and for none that hands it bare",
    () =>
      Effect.gen(function* () {
        const [recorded] = recordedOf(readRecording("title-call")).titleCalls;
        const asked = recorded?.asked;
        assert.isDefined(asked);
        assert.isUndefined(asked?.framed);
        const options = {
          systemPrompt: asked?.systemPrompt ?? "",
          model: asked?.model ?? "",
          tools: [...(asked?.tools ?? [])],
          persistSession: asked?.persistSession ?? true,
        };
        const called = (prompt: string) =>
          Effect.scoped(Effect.exit(replayRecording("title-call").queryOnce({ prompt, options })));

        const framed = yield* called(titlePromptOf(asked?.prompt ?? ""));
        const bare = yield* called(asked?.prompt ?? "");

        assert.isTrue(Exit.isSuccess(framed));
        assert.include(
          String(Exit.isFailure(bare) ? bare.cause : ""),
          "holds no title call that asks the same",
        );
      }),
  );

  it("a recorded title call not marked framed is framed, even when its message begins as the frame does", () => {
    const message = titlePromptOf("Reply with only the word one.");

    assert.isTrue(playsFor(recordedTitle(message, false), titlePromptOf(message)));
    assert.isFalse(playsFor(recordedTitle(message, false), message));
  });

  it("a recorded title call marked framed plays for the prompt it holds, and not for that prompt framed again", () => {
    const prompt = titlePromptOf("Fix the flaky login test");

    assert.isTrue(playsFor(recordedTitle(prompt, true), prompt));
    assert.isFalse(playsFor(recordedTitle(prompt, true), titlePromptOf(prompt)));
  });
});

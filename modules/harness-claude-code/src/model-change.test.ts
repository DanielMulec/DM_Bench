import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { AgentSdkFailed } from "./agent-sdk.ts";
import { recordedMessages } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import {
  answersOf,
  connect,
  hostOn,
  noting,
  playUntil,
  send,
  settingsOf,
  startSession,
  throwawayDataFolder,
  turnsEnded,
  untilDeclared,
} from "./test-support/next-message.ts";

const secondTurn = "second-turn";
const [first = "", second = ""] = recordedMessages(secondTurn);
const handedIn = (message: string) => `handed in ${JSON.stringify(message)}`;
// Haiku 4.5 is declared with no thinking levels in `picked-model.jsonl`'s start-up answer.
const modelWithoutLevels = "claude-haiku-4-5-20251001";

type Start = Parameters<NonNullable<PlaybackOptions["startedWith"]>>[0];

/** Each query of the recording started as the test's Session starts it: query 0 with `first`. */
const queriesStartedWith =
  (...starts: ReadonlyArray<Partial<Record<"model" | "effort", string>>>) =>
  (start: Start, query: number): Start => ({ ...start, ...starts[query] });

/** A Session on `secondTurn` set to `picks` before its first message, which has ended. */
const afterTheFirstTurn = (played: ReturnType<typeof noting>, picks: OptionPicks = {}) =>
  Effect.gen(function* () {
    const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
    const sessionId = yield* startSession(client, secondTurn);
    yield* untilDeclared(client, sessionId);
    if (Object.keys(picks).length > 0) {
      yield* client.ChangeSessionSettings({ sessionId, picks });
    }
    yield* send(client, sessionId, first);
    yield* playUntil(client, sessionId, turnsEnded(1));
    return { client, sessionId };
  });

describe("a changed Model or thinking level on Claude Code's running process", () => {
  for (const [what, picks, set] of [
    ["Model", { [modelOption]: "sonnet" }, ["setModel sonnet"]],
    ["thinking level", { [thinkingLevelOption]: "low" }, ["applyFlagSettings low"]],
    [
      "Model and thinking level at once",
      { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
      ["setModel sonnet", "applyFlagSettings low"],
    ],
  ] as const) {
    it.effect(
      `a Turn after a changed ${what} is answered on the query of the Turn before, which was told it before it got the message`,
      () =>
        Effect.gen(function* () {
          const played = noting(secondTurn);
          const { client, sessionId } = yield* afterTheFirstTurn(played);

          yield* client.ChangeSessionSettings({ sessionId, picks });
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.happened, [handedIn(first), ...set, handedIn(second)]);
          assert.deepStrictEqual(
            whole.turns.map((turn) => turn.end?.reason),
            ["completed", "completed"],
          );
          assert.strictEqual(answersOf(whole).at(-1), "teapot");
        }),
    );
  }

  it.effect(
    "a pick that is the same as the process runs with is set on it no more, and a value picked anew is",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ model: "sonnet" }),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [thinkingLevelOption]: "max" } });
        yield* send(client, sessionId, second);
        yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.settingsSet, ["applyFlagSettings max"]);
      }),
  );

  for (const [what, picks, back, starts] of [
    [
      "Model",
      { [modelOption]: "sonnet" },
      { [modelOption]: null },
      [{ model: "sonnet" }, {}] as const,
    ],
    [
      "thinking level",
      { [thinkingLevelOption]: "low" },
      { [thinkingLevelOption]: null },
      [{ effort: "low" }, {}] as const,
    ],
  ] as const) {
    it.effect(
      `a ${what} set back to Default starts the next Turn on a new query that resumes the conversation and is handed no ${what}`,
      () =>
        Effect.gen(function* () {
          const played = noting(secondTurn, { startedWith: queriesStartedWith(...starts) });
          const { client, sessionId } = yield* afterTheFirstTurn(played, picks);

          yield* client.ChangeSessionSettings({ sessionId, picks: back });
          const afterTheChange = played.queries();
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
          assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
          assert.deepStrictEqual(
            played.started.map(({ effort, model }) => ({ model, effort })),
            [
              { model: undefined, effort: undefined, ...starts[0] },
              { model: undefined, effort: undefined },
            ],
          );
          assert.isNotNull(played.started[1]?.resume ?? null);
          assert.deepStrictEqual(played.settingsSet, []);
          assert.strictEqual(answersOf(whole).at(-1), "teapot");
        }),
    );
  }

  it.effect(
    "a thinking level the new Model does not offer is back on Default, and the next Turn runs on a new query with the new Model and no effort",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith(
            { model: "sonnet", effort: "max" },
            { model: modelWithoutLevels },
          ),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
          [thinkingLevelOption]: "max",
        });

        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: modelWithoutLevels },
        });
        const saved = (yield* settingsOf(client, sessionId)).settings.picks;
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(saved, { [modelOption]: modelWithoutLevels });
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ effort, model }) => ({ model, effort })),
          [
            { model: "sonnet", effort: "max" },
            { model: modelWithoutLevels, effort: undefined },
          ],
        );
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  const refusal = "Model 'sonnet' is not available to this organization.";
  for (const [what, answer, words] of [
    ["refuses", Effect.fail(new AgentSdkFailed({ message: refusal })), refusal],
    ["gives no answer to", Effect.never, null],
  ] as const) {
    it.effect(
      `a Model the running query ${what} within the limit fails the Turn with Claude Code's words, and its message is not handed in`,
      () =>
        Effect.gen(function* () {
          const played = noting(secondTurn, {}, (setting) =>
            setting.startsWith("setModel") ? answer : Effect.void,
          );
          const { client, sessionId } = yield* afterTheFirstTurn(played);

          yield* client.ChangeSessionSettings({
            sessionId,
            picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
          });
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(played.handedIn, [first]);
          assert.deepStrictEqual(played.settingsSet, ["setModel sonnet"]);
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
          assert.strictEqual(whole.turns[1]?.end?.message, words);
        }),
    );
  }

  it.effect(
    "an effort level the running query refuses fails the Turn with Claude Code's words, after the Model it took, and its message is not handed in",
    () =>
      Effect.gen(function* () {
        const words = "Effort level low is not available.";
        const played = noting(secondTurn, {}, (setting) =>
          setting.startsWith("applyFlagSettings")
            ? Effect.fail(new AgentSdkFailed({ message: words }))
            : Effect.void,
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.handedIn, [first]);
        assert.deepStrictEqual(played.settingsSet, ["setModel sonnet", "applyFlagSettings low"]);
        assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
        assert.strictEqual(whole.turns[1]?.end?.message, words);
      }),
  );

  it.effect(
    "with Claude Code's program on disk replaced, a Turn with another Model runs on a new query started with it",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({}, { model: "sonnet" }),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        played.replaceProgram();
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ model }) => model),
          [undefined, "sonnet"],
        );
        assert.isNotNull(played.started[1]?.resume ?? null);
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "with Claude Code's program on disk replaced, a Turn with the Model the process started with runs on the old query",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ model: "sonnet" }),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
        });

        played.replaceProgram();
        yield* client.ChangeSessionSettings({ sessionId, picks: { [thinkingLevelOption]: "low" } });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.settingsSet, ["applyFlagSettings low"]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );
});

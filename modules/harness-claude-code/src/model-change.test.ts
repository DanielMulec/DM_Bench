import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { OptionPicks } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit } from "effect";

import { AgentQueryClosed, AgentSdkFailed } from "./agent-sdk.ts";
import { recordedMessages } from "./recordings.ts";
import type { SettingCall } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import {
  answersOf,
  commandsNamed,
  connect,
  firstResultOf,
  hostOn,
  modeReport,
  noting,
  playUntil,
  send,
  settingsOf,
  startSession,
  taskClosings,
  taskOpen,
  throwawayDataFolder,
  turnsEnded,
  untilCommandListed,
  untilDeclared,
  untilStill,
} from "./test-support/next-message.ts";

const secondTurn = "second-turn";
const backgroundCommand = "background-command-finished";
const [startsTheCommand = "", meanwhile = ""] = recordedMessages(backgroundCommand);
const [first = "", second = ""] = recordedMessages(secondTurn);
// Haiku 4.5 is declared with no thinking levels in `picked-model.jsonl`'s start-up answer.
const modelWithoutLevels = "claude-haiku-4-5-20251001";

const toSonnet = { setModel: "sonnet" } as const;
const toDefault = { setModel: "default" } as const;
const toLow = { applyFlagSettings: { effortLevel: "low" } } as const;

type Start = Parameters<NonNullable<PlaybackOptions["startedWith"]>>[0];

/** Each query of the recording started as the test's Session starts it: query 0 with `first`. */
const queriesStartedWith =
  (...starts: ReadonlyArray<Partial<Record<"model" | "effort", string>>>) =>
  (start: Start, query: number): Start => ({ ...start, ...starts[query] });

/** The Model and effort each query was started with. */
const startedPicks = (played: ReturnType<typeof noting>) =>
  played.started.map(({ effort, model }) => ({ model, effort }));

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
    ["Model", { [modelOption]: "sonnet" }, [toSonnet]],
    ["thinking level", { [thinkingLevelOption]: "low" }, [toLow]],
    [
      "Model and thinking level at once",
      { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
      [toSonnet, toLow],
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
          assert.deepStrictEqual(played.happened, [
            { handedIn: first },
            ...set,
            { handedIn: second },
          ]);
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
        assert.deepStrictEqual(played.settingsSet, [{ applyFlagSettings: { effortLevel: "max" } }]);
      }),
  );

  it.effect(
    "a Model set back to Default is set on the query of the Turn before as Claude Code's `default`, which was told it before it got the message",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ model: "sonnet" }),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: null } });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.happened, [
          { handedIn: first },
          toDefault,
          { handedIn: second },
        ]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "after a picked Model, a new query that resumes the conversation on Default is handed Claude Code's `default`, which a query handed no Model would not run",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ model: "sonnet", effort: "low" }, {}),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
          [thinkingLevelOption]: "low",
        });

        // The thinking level set back to Default needs a new query, as a restart does.
        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: null, [thinkingLevelOption]: null },
        });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(startedPicks(played), [
          { model: "sonnet", effort: "low" },
          { model: "default", effort: undefined },
        ]);
        assert.isNotNull(played.started[1]?.resume ?? null);
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a thinking level set back to Default starts the next Turn on a new query that resumes the conversation and is handed no thinking level",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ effort: "low" }, {}),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [thinkingLevelOption]: "low",
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [thinkingLevelOption]: null } });
        const afterTheChange = played.queries();
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(startedPicks(played), [
          { model: "default", effort: "low" },
          { model: "default", effort: undefined },
        ]);
        assert.isNotNull(played.started[1]?.resume ?? null);
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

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
        assert.deepStrictEqual(startedPicks(played), [
          { model: "sonnet", effort: "max" },
          { model: modelWithoutLevels, effort: undefined },
        ]);
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  const refusal = "Model 'sonnet' is not available to this organization.";
  for (const [what, answer, words, thenDefault, setThen] of [
    [
      "refuses",
      Effect.fail(new AgentSdkFailed({ message: refusal })),
      refusal,
      "is answered on the same query, which runs on Default still",
      [toSonnet],
    ],
    [
      "gives no answer to",
      Effect.never,
      null,
      "is answered on the same query, set to Default again",
      [toSonnet, toDefault],
    ],
  ] as const) {
    it.effect(
      `a Model the running query ${what} within the limit fails the Turn with Claude Code's words, and its message is not handed in; a Turn on Default then ${thenDefault}`,
      () =>
        Effect.gen(function* () {
          const played = noting(
            secondTurn,
            {},
            {
              beforeSetting: (setting) =>
                "setModel" in setting && setting.setModel === "sonnet" ? answer : Effect.void,
            },
          );
          const { client, sessionId } = yield* afterTheFirstTurn(played);

          yield* client.ChangeSessionSettings({
            sessionId,
            picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
          });
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          const afterTheFailure = { handedIn: [...played.handedIn], queries: played.queries() };
          yield* client.ChangeSessionSettings({
            sessionId,
            picks: { [modelOption]: null, [thinkingLevelOption]: null },
          });
          yield* send(client, sessionId, second);
          const onDefault = yield* playUntil(client, sessionId, turnsEnded(3));

          assert.deepStrictEqual(afterTheFailure, {
            handedIn: [first],
            queries: { started: 1, ended: 0 },
          });
          assert.deepStrictEqual(played.settingsSet, [...setThen]);
          assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
          assert.strictEqual(whole.turns[1]?.end?.message, words);
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.strictEqual(onDefault.turns[2]?.end?.reason, "completed");
          assert.strictEqual(answersOf(onDefault).at(-1), "teapot");
        }),
    );
  }

  it.effect(
    "an effort level the running query refuses fails the Turn with Claude Code's words, after the Model it took, and its message is not handed in; a Turn on the Default effort then is answered on the same query",
    () =>
      Effect.gen(function* () {
        const words = "Effort level low is not available.";
        const played = noting(
          secondTurn,
          {},
          {
            beforeSetting: (setting) =>
              "applyFlagSettings" in setting
                ? Effect.fail(new AgentSdkFailed({ message: words }))
                : Effect.void,
          },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        const handedInAtTheFailure = [...played.handedIn];
        yield* client.ChangeSessionSettings({ sessionId, picks: { [thinkingLevelOption]: null } });
        yield* send(client, sessionId, second);
        const onDefault = yield* playUntil(client, sessionId, turnsEnded(3));

        assert.deepStrictEqual(handedInAtTheFailure, [first]);
        assert.deepStrictEqual(played.settingsSet, [toSonnet, toLow]);
        assert.strictEqual(whole.turns[1]?.end?.reason, "failed");
        assert.strictEqual(whole.turns[1]?.end?.message, words);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(onDefault.turns[2]?.end?.reason, "completed");
        assert.strictEqual(answersOf(onDefault).at(-1), "teapot");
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
          ["default", "sonnet"],
        );
        assert.isNotNull(played.started[1]?.resume ?? null);
        assert.deepStrictEqual(played.settingsSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "with Claude Code's program on disk replaced, a Turn set back to Default from the Model the process started with runs on a new query handed Claude Code's `default`",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: queriesStartedWith({ model: "sonnet" }, {}),
        });
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "sonnet",
        });

        played.replaceProgram();
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: null } });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ model }) => model),
          ["sonnet", "default"],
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
        assert.deepStrictEqual(played.settingsSet, [toLow]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a Model whose call gave no answer in time, which Claude Code took late, is set again when the Model before it is picked, and the Turn is answered on the same query",
    () =>
      Effect.gen(function* () {
        const late = yield* Deferred.make<void>();
        const takenLate = yield* Deferred.make<SettingCall>();
        const played = noting(
          secondTurn,
          { startedWith: queriesStartedWith({ model: "haiku" }) },
          {
            beforeSetting: (setting) =>
              "setModel" in setting && setting.setModel === "sonnet"
                ? Effect.andThen(
                    Effect.forkDetach(
                      Effect.andThen(Deferred.await(late), Deferred.succeed(takenLate, setting)),
                    ),
                    Effect.never,
                  )
                : Effect.void,
          },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played, {
          [modelOption]: "haiku",
        });

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, second);
        const timedOut = yield* playUntil(client, sessionId, turnsEnded(2));
        yield* Deferred.succeed(late, undefined);
        const tookLate = yield* Deferred.await(takenLate);
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "haiku" } });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(3));

        assert.deepStrictEqual(
          timedOut.turns.map((turn) => turn.end?.reason),
          ["completed", "failed"],
        );
        assert.deepStrictEqual(tookLate, toSonnet);
        assert.deepStrictEqual(played.settingsSet, [toSonnet, { setModel: "haiku" }]);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.handedIn, [first, second]);
        assert.strictEqual(whole.turns[2]?.end?.reason, "completed");
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  for (const [what, held, setBefore, plan] of [
    ["the Model is set", "setModel", [toSonnet], false],
    [
      "the effort level is set, with Plan still to come",
      "applyFlagSettings",
      [toSonnet, toLow],
      true,
    ],
  ] as const) {
    it.effect(
      `a stop while ${what}, on a stream a Background Task holds, is not held up: the Turn ends as interrupted, which closes the task as interrupted, and the stream with it, and no further setting and no message reach the query`,
      () =>
        Effect.gen(function* () {
          const gate = yield* Deferred.make<void>();
          const heldCallEntered = yield* Deferred.make<void>();
          const heldCallGone = yield* Deferred.make<Exit.Exit<void>>();
          const played = noting(
            backgroundCommand,
            {},
            {
              beforeSetting: (setting) =>
                held in setting
                  ? Effect.andThen(
                      Deferred.succeed(heldCallEntered, undefined),
                      Deferred.await(gate),
                    ).pipe(Effect.onExit((exit) => Deferred.succeed(heldCallGone, exit)))
                  : Effect.void,
              answersInterruptWith: firstResultOf(backgroundCommand),
            },
          );
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, backgroundCommand);
          yield* untilDeclared(client, sessionId);
          yield* send(client, sessionId, startsTheCommand);
          yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

          yield* client.ChangeSessionSettings({
            sessionId,
            plan,
            picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
          });
          yield* send(client, sessionId, meanwhile);
          yield* playUntil(client, sessionId, () => played.settingsSet.length === setBefore.length);
          yield* Deferred.await(heldCallEntered);
          yield* client.StopTurn({ sessionId });
          const whole = yield* untilStill(
            client,
            sessionId,
            (now) => turnsEnded(2)(now) && !taskOpen(now),
          );
          const heldCall = yield* Deferred.await(heldCallGone);
          yield* untilStill(client, sessionId, () => played.queries().ended === 1);
          const atTheEnd = played.queries();

          assert.deepStrictEqual(played.settingsSet, [...setBefore]);
          assert.deepStrictEqual(played.handedIn, [startsTheCommand]);
          assert.strictEqual(whole.turns[1]?.end?.reason, "interrupted");
          assert.deepStrictEqual(taskClosings(whole), ["interrupted"]);
          assert.deepStrictEqual(atTheEnd, { started: 1, ended: 1 });
          assert.isTrue(Exit.hasInterrupts(heldCall));
        }),
    );
  }

  it.effect(
    "a mode Claude Code reports while the Model is set is set back to the Session's before the message",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const played = noting(
          secondTurn,
          {},
          {
            beforeSetting: (setting) =>
              "setModel" in setting ? Deferred.await(gate) : Effect.void,
          },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, second);
        yield* playUntil(client, sessionId, () => played.settingsSet.length === 1);
        yield* played.announce(modeReport("acceptEdits"));
        yield* played.announce(commandsNamed("after-the-mode"));
        yield* untilCommandListed(client, sessionId, "after-the-mode");
        yield* Deferred.succeed(gate, undefined);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.happened, [
          { handedIn: first },
          toSonnet,
          { setPermissionMode: "default" },
          { handedIn: second },
        ]);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a query that ends while the Model is set takes no further setting and no message; the message goes to a new query once, as it was never read",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const played = noting(
          secondTurn,
          { startedWith: queriesStartedWith({}, { model: "sonnet", effort: "low" }) },
          {
            beforeSetting: (setting) =>
              "setModel" in setting ? Deferred.await(gate) : Effect.void,
          },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* send(client, sessionId, second);
        yield* playUntil(client, sessionId, () => played.settingsSet.length === 1);
        yield* played.endQuery();
        yield* playUntil(client, sessionId, () => played.queries().ended === 1);
        yield* Deferred.succeed(gate, undefined);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.happened, [
          { handedIn: first },
          toSonnet,
          { handedIn: second },
        ]);
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(startedPicks(played), [
          { model: "default", effort: undefined },
          { model: "sonnet", effort: "low" },
        ]);
        assert.strictEqual(whole.turns[1]?.end?.reason, "completed");
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a Model whose call the query closes before Claude Code answered fails no Turn: the message goes once to a new query",
    () =>
      Effect.gen(function* () {
        const closed = yield* Deferred.make<void>();
        const played = noting(
          secondTurn,
          { startedWith: queriesStartedWith({}, { model: "sonnet" }) },
          {
            beforeSetting: (setting) =>
              "setModel" in setting
                ? Effect.andThen(
                    Deferred.succeed(closed, undefined),
                    Effect.fail(
                      new AgentQueryClosed({ message: "Query closed before response received" }),
                    ),
                  )
                : Effect.void,
          },
        );
        const { client, sessionId } = yield* afterTheFirstTurn(played);

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, second);
        yield* Deferred.await(closed);
        yield* played.announce(commandsNamed("after-the-closed-call"));
        yield* untilCommandListed(client, sessionId, "after-the-closed-call");
        yield* played.endQuery();
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.happened, [
          { handedIn: first },
          toSonnet,
          { handedIn: second },
        ]);
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(startedPicks(played), [
          { model: "default", effort: undefined },
          { model: "sonnet", effort: undefined },
        ]);
        assert.strictEqual(whole.turns[1]?.end?.reason, "completed");
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );
});

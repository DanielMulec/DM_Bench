import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";

import { recordedMessages } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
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

const secondQueryStartedWith =
  (changed: Partial<Record<"permissionMode" | "model" | "effort", string>>) =>
  (start: Parameters<NonNullable<PlaybackOptions["startedWith"]>>[0], query: number) =>
    query === 1
      ? {
          ...start,
          ...changed,
          allowDangerouslySkipPermissions: changed.permissionMode === "bypassPermissions",
        }
      : start;

const inPlanMode = (line: Played): Played =>
  "out" in line && line.out.type === "system" && line.out.subtype === "init"
    ? { ...line, out: { ...line.out, permissionMode: "plan" as const } }
    : line;

describe("a change of what a Session is set to, with the next message, in the Claude Code Harness Adapter", () => {
  it.effect(
    "a changed Model, thinking level and Permission Mode while the process is idle are saved and leave it; changed back before the next message, the Turn is answered on the same query",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "acceptEdits",
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* TestClock.adjust("1 minute");
        const saved = (yield* settingsOf(client, sessionId)).settings;
        const afterTheChange = played.queries();
        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "askForApproval",
          picks: { [modelOption]: null, [thinkingLevelOption]: null },
        });
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(saved.permissionMode, "acceptEdits");
        assert.deepStrictEqual(saved.picks, {
          [modelOption]: "sonnet",
          [thinkingLevelOption]: "low",
        });
        assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.modesSet, []);
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  for (const [permissionMode, mode, bypass] of [
    ["acceptEdits", "acceptEdits", undefined],
    ["fullAccess", "bypassPermissions", true],
  ] as const) {
    it.effect(
      `the next Turn after a change to ${permissionMode} runs on a new query that resumes the conversation in that mode, ${bypass === true ? "with" : "without"} the option that permits bypassing, and no call set a mode on the old query`,
      () =>
        Effect.gen(function* () {
          const played = noting(secondTurn, {
            startedWith: secondQueryStartedWith({ permissionMode: mode }),
          });
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, secondTurn);
          yield* send(client, sessionId, first);
          yield* playUntil(client, sessionId, turnsEnded(1));

          yield* client.ChangeSessionSettings({ sessionId, permissionMode });
          const afterTheChange = played.queries();
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
          assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
          assert.deepStrictEqual(
            played.started.map((start) => [start.permissionMode, start.bypass]),
            [
              ["default", undefined],
              [mode, bypass],
            ],
          );
          assert.isNotNull(played.started[1]?.resume ?? null);
          assert.deepStrictEqual(played.modesSet, []);
          assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
          assert.strictEqual(answersOf(whole).at(-1), "teapot");
        }),
    );
  }

  for (const [what, change, startsWith] of [
    ["Model", { [modelOption]: "sonnet" }, { model: "sonnet" }],
    ["thinking level", { [thinkingLevelOption]: "low" }, { effort: "low" }],
  ] as const) {
    it.effect(`the next Turn after a changed ${what} runs on a new query that starts with it`, () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, { startedWith: secondQueryStartedWith(startsWith) });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* client.ChangeSessionSettings({ sessionId, picks: change });
        const afterTheChange = played.queries();
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ effort, model }) => ({ model, effort })),
          [
            { model: undefined, effort: undefined },
            { model: undefined, effort: undefined, ...startsWith },
          ],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
    );
  }

  it.effect(
    "the next Turn after a pick set back to Default runs on a new query that hands Claude Code no Model",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: (start, query) => (query === 0 ? { ...start, model: "sonnet" } : start),
        });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* untilDeclared(client, sessionId);
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: null } });
        const afterTheChange = played.queries();
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map(({ model }) => model),
          ["sonnet", undefined],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  for (const [switched, plan, mode] of [
    ["on", true, "plan"],
    ["off", false, "default"],
  ] as const) {
    it.effect(
      `Plan switched ${switched} between two Turns is set on the running query before the message is handed in, and the Turn is answered on it`,
      () =>
        Effect.gen(function* () {
          const modeTaken = yield* Deferred.make<void>();
          // Switched off, the first query starts in Claude Code's plan mode and reports it.
          const played = noting(
            secondTurn,
            {
              startedWith: (start, query) =>
                query === 0 && !plan ? { ...start, permissionMode: "plan" } : start,
              edit: (lines, query) => (query === 0 && !plan ? lines.map(inPlanMode) : lines),
            },
            Deferred.await(modeTaken),
          );
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, secondTurn);
          yield* client.ChangeSessionSettings({ sessionId, plan: !plan });
          yield* send(client, sessionId, first);
          yield* playUntil(client, sessionId, turnsEnded(1));

          yield* client.ChangeSessionSettings({ sessionId, plan });
          yield* send(client, sessionId, second);
          yield* playUntil(client, sessionId, () => played.modesSet.length === 1);
          for (let asked = 0; asked < 100; asked += 1) {
            yield* client.DescribeHost();
          }
          const handedInWhileTheModeIsSet = played.handedIn.length;
          yield* Deferred.succeed(modeTaken, undefined);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.strictEqual(handedInWhileTheModeIsSet, 1);
          assert.strictEqual(played.handedIn.length, 2);
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.modesSet, [mode]);
          assert.deepStrictEqual(
            whole.turns.map((turn) => turn.end?.reason),
            ["completed", "completed"],
          );
          assert.strictEqual(answersOf(whole).at(-1), "teapot");
        }),
    );
  }
});

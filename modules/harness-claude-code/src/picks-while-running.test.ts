import { Approve, modelOption, SessionItemId, thinkingLevelOption } from "@dm-bench/core/shapes";
import type {
  SessionId,
  SettingsChange,
  SettingsOfSession,
  WholeSession,
} from "@dm-bench/core/shapes";
import type { HostClient } from "@dm-bench/core/client";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Queue, Stream } from "effect";
import { randomUUID } from "node:crypto";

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
  taskOpen,
  throwawayDataFolder,
  turnsEnded,
  untilDeclared,
  wholeOf,
} from "./test-support/next-message.ts";

const messageIntoTurn = "message-into-turn";
const [startsTheTool = "", intoTheTurn = ""] = recordedMessages(messageIntoTurn);
const secondTurn = "second-turn";
const [first = "", second = ""] = recordedMessages(secondTurn);
const backgroundCommand = "background-command-finished";
const [startsTheCommand = ""] = recordedMessages(backgroundCommand);
const planApprovedAcceptEdits = "plan-approved-accept-edits";
const [planned = ""] = recordedMessages(planApprovedAcceptEdits);

const toolRunning = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "ToolCall" && item.closing === null);

const turnRuns = (whole: WholeSession) => whole.turns.some((turn) => turn.end === null);

/** Every change of the Session's settings a second Client is told, as it is told them. */
const toldTo = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told = yield* Queue.unbounded<SettingsOfSession>();
  yield* client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runForEach((settings) => Queue.offer(told, settings)),
    Effect.forkScoped,
  );
  yield* Queue.take(told);
  return told;
});

/** Takes what the Client is told until it is told that Permission Mode. */
const toldMode = Effect.fnUntraced(function* (
  told: Queue.Queue<SettingsOfSession>,
  permissionMode: string,
) {
  for (;;) {
    const settings = yield* Queue.take(told);
    if (settings.settings.permissionMode === permissionMode) {
      return settings;
    }
  }
});

const sendRefused = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    const refused = yield* Effect.flip(client.SendMessage({ sessionId, itemId, text }));
    return { itemId, refused };
  });

const secondQueryStartedWith =
  (changed: Partial<Record<"permissionMode" | "model" | "effort", string>>) =>
  (start: Parameters<NonNullable<PlaybackOptions["startedWith"]>>[0], query: number) =>
    query === 1 ? { ...start, ...changed } : start;

const isOut = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;

/** The recording without the Turn of its second message: the command's end opens the next Turn. */
const withoutTheMessageMeanwhile: PlaybackOptions = {
  edit: (lines) => {
    const meanwhile = lines.flatMap((line, at) => ("in" in line ? [at] : []))[1] ?? lines.length;
    const ends = lines.findIndex((line) => isOut(line, "task_updated"));
    return [...lines.slice(0, meanwhile), ...lines.slice(ends)];
  },
};

describe("a pick while a Turn runs, in the Claude Code Harness Adapter", () => {
  it.effect(
    "a Permission Mode picked while a Turn runs is saved and a second Client is told at once; a message sent into the Turn is refused with its reason and not saved, and once the mode is picked back, it is taken and answered in the Turn, on which nothing was set",
    () =>
      Effect.gen(function* () {
        const played = noting(messageIntoTurn);
        const host = yield* hostOn(yield* throwawayDataFolder, played.sdk);
        const client = yield* connect(host);
        const other = yield* connect(host);
        const sessionId = yield* startSession(client, messageIntoTurn);
        const told = yield* toldTo(other, sessionId);
        yield* send(client, sessionId, startsTheTool);
        const running = yield* playUntil(client, sessionId, toolRunning);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const toldWhileRunning = yield* toldMode(told, "askForApproval");
        const { itemId, refused } = yield* sendRefused(client, sessionId, intoTheTurn);
        const afterTheRefusal = yield* wholeOf(client, sessionId);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        const toldBack = yield* toldMode(told, "fullAccess");
        const taken = yield* send(client, sessionId, intoTheTurn);
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));

        assert.strictEqual(running.turns[0]?.permissionMode, "fullAccess");
        assert.strictEqual(toldWhileRunning.settings.permissionMode, "askForApproval");
        assert.strictEqual(
          refused._tag === "SendRefused" ? refused.reason : refused._tag,
          "permissionModeChanged",
        );
        assert.include(refused.message, "askForApproval");
        assert.isTrue(turnRuns(afterTheRefusal));
        assert.isUndefined(afterTheRefusal.items.find((item) => item.id === itemId));
        assert.strictEqual(toldBack.settings.permissionMode, "fullAccess");
        assert.strictEqual(
          whole.items.find((item) => item.id === taken)?.turnId,
          whole.turns[0]?.id,
        );
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.modesSet, []);
      }),
  );

  for (const [what, change] of [
    ["Model", { picks: { [modelOption]: "sonnet" } }],
    ["thinking level", { picks: { [thinkingLevelOption]: "low" } }],
    ["Plan", { plan: true }],
  ] as const satisfies ReadonlyArray<readonly [string, SettingsChange]>) {
    it.effect(
      `a ${what} picked while a Turn runs is saved, a message sent into the Turn is answered in it, and nothing was set on its query`,
      () =>
        Effect.gen(function* () {
          const played = noting(messageIntoTurn);
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, messageIntoTurn);
          yield* untilDeclared(client, sessionId);
          yield* send(client, sessionId, startsTheTool);
          yield* playUntil(client, sessionId, toolRunning);

          yield* client.ChangeSessionSettings({ sessionId, ...change });
          const saved = (yield* settingsOf(client, sessionId)).settings;
          const taken = yield* send(client, sessionId, intoTheTurn);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.deepStrictEqual(
            { plan: saved.plan, picks: saved.picks },
            { plan: change.plan ?? false, picks: change.picks ?? {} },
          );
          assert.strictEqual(
            whole.items.find((item) => item.id === taken)?.turnId,
            whole.turns[0]?.id,
          );
          assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.modesSet, []);
        }),
    );
  }

  it.effect(
    "the Turn after a Permission Mode picked while the one before ran runs on a new query in that mode, which resumes the conversation",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: secondQueryStartedWith({ permissionMode: "acceptEdits" }),
        });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* send(client, sessionId, first);

        const running = yield* wholeOf(client, sessionId);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(turnRuns(running));
        assert.deepStrictEqual(played.queries(), { started: 2, ended: 1 });
        assert.deepStrictEqual(
          played.started.map((start) => start.permissionMode),
          ["default", "acceptEdits"],
        );
        assert.isNotNull(played.started[1]?.resume ?? null);
        assert.deepStrictEqual(played.modesSet, []);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.permissionMode),
          ["askForApproval", "acceptEdits"],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "the Turn after Plan picked while the one before ran is answered on the same query, set to plan mode before its message",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* send(client, sessionId, first);

        const running = yield* wholeOf(client, sessionId);
        yield* client.ChangeSessionSettings({ sessionId, plan: true });
        yield* playUntil(client, sessionId, turnsEnded(1));
        const modesSetInTheTurn = [...played.modesSet];
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(turnRuns(running));
        assert.deepStrictEqual(modesSetInTheTurn, []);
        assert.deepStrictEqual(played.modesSet, ["plan"]);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "the Turn after a Model and a thinking level picked while the one before ran starts with them",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn, {
          startedWith: secondQueryStartedWith({ model: "sonnet", effort: "low" }),
        });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, secondTurn);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, first);

        const running = yield* wholeOf(client, sessionId);
        yield* client.ChangeSessionSettings({
          sessionId,
          picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
        });
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(turnRuns(running));
        assert.deepStrictEqual(
          played.started.map(({ effort, model }) => ({ model, effort })),
          [
            { model: undefined, effort: undefined },
            { model: "sonnet", effort: "low" },
          ],
        );
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a message sent into a Turn the Harness started by itself, on a process of the Permission Mode the Session was on before it was changed, is refused with its reason and not saved",
    () =>
      Effect.gen(function* () {
        const played = noting(backgroundCommand, withoutTheMessageMeanwhile);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, backgroundCommand);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const harnessTurn = yield* playUntil(
          client,
          sessionId,
          (whole) => whole.turns.length === 2 && turnRuns(whole),
        );
        const { itemId, refused } = yield* sendRefused(client, sessionId, "Reply with ok.");
        const afterTheRefusal = yield* wholeOf(client, sessionId);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isNotNull(harnessTurn.turns[1]?.harnessStarted ?? null);
        assert.strictEqual(harnessTurn.turns[1]?.permissionMode, "fullAccess");
        assert.strictEqual(
          refused._tag === "SendRefused" ? refused.reason : refused._tag,
          "permissionModeChanged",
        );
        assert.isUndefined(afterTheRefusal.items.find((item) => item.id === itemId));
        assert.isUndefined(whole.items.find((item) => item.id === itemId));
        assert.strictEqual(whole.turns[1]?.end?.reason, "completed");
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.modesSet, []);
      }),
  );

  it.effect(
    "a plan approved after the Permission Mode was changed during its Turn goes on in the new Permission Mode, and Plan turns off",
    () =>
      Effect.gen(function* () {
        const played = noting(planApprovedAcceptEdits);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, planApprovedAcceptEdits);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* send(client, sessionId, planned);
        const waiting = yield* playUntil(client, sessionId, (whole) =>
          whole.items.some(
            (item) => item.content._tag === "HarnessRequest" && item.closing === null,
          ),
        );
        const request = waiting.items.find((item) => item.content._tag === "HarnessRequest");

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
        yield* client.AnswerRequest({
          sessionId,
          itemId: request?.id ?? SessionItemId.make(randomUUID()),
          answer: new Approve({}),
        });
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));
        const after = (yield* settingsOf(client, sessionId)).settings;

        assert.strictEqual(waiting.turns[0]?.permissionMode, "askForApproval");
        assert.deepStrictEqual(played.modesSet, ["acceptEdits"]);
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.strictEqual(
          whole.items.filter((item) => item.content._tag === "HarnessRequest").length,
          1,
        );
        assert.deepStrictEqual([after.permissionMode, after.plan], ["acceptEdits", false]);
      }),
  );
});

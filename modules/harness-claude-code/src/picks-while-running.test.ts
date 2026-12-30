import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { Approve, modelOption, SessionItemId, thinkingLevelOption } from "@dm-bench/core/shapes";
import type {
  PermissionMode,
  SessionId,
  SessionSettings,
  SettingsChange,
  SettingsOfSession,
  WholeSession,
} from "@dm-bench/core/shapes";
import type { HostClient } from "@dm-bench/core/client";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { randomUUID } from "node:crypto";

import { AgentSdkFailed } from "./agent-sdk.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import {
  answersOf,
  connect,
  firstResultOf,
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
  signallingInterrupt,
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

/** Takes what the Client is told until what it is told holds. */
const toldUntil = Effect.fnUntraced(function* (
  told: Queue.Queue<SettingsOfSession>,
  holds: (settings: SessionSettings) => boolean,
) {
  for (;;) {
    const { settings } = yield* Queue.take(told);
    if (holds(settings)) {
      return settings;
    }
  }
});

const toldMode = (told: Queue.Queue<SettingsOfSession>, permissionMode: PermissionMode) =>
  toldUntil(told, (settings) => settings.permissionMode === permissionMode);

/** Plays `plan-approved-accept-edits` up to its plan approval, the Session on Ask for approval. */
const planWaiting = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
  yield* send(client, sessionId, planned);
  const waiting = yield* playUntil(client, sessionId, (whole) =>
    whole.items.some((item) => item.content._tag === "HarnessRequest" && item.closing === null),
  );
  const request = waiting.items.find((item) => item.content._tag === "HarnessRequest");
  assert.isDefined(request);
  return { waiting, request };
});

const refusalOf = (refused: { readonly _tag: string; readonly message: string }) =>
  "reason" in refused && typeof refused.reason === "string" ? refused.reason : refused._tag;

/**
 * The recording's query, on which Claude Code refuses `bypassPermissions`, as a process started
 * without the option that permits it does; the recorded mode change is made in its place.
 */
const refusingBypass = (sdk: AgentSdk): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      setPermissionMode: (mode) =>
        mode === "bypassPermissions"
          ? Effect.andThen(
              running.setPermissionMode("acceptEdits"),
              Effect.fail(new AgentSdkFailed({ message: "Cannot set permission mode." })),
            )
          : running.setPermissionMode(mode),
    })),
});

const sendRefused = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    const refused = yield* Effect.flip(client.SendMessage({ sessionId, itemId, text }));
    return { itemId, refused };
  });

const secondQueryStartedWith =
  (changed: { readonly permissionMode: string }) =>
  (start: Parameters<NonNullable<PlaybackOptions["startedWith"]>>[0], query: number) =>
    query === 1 ? { ...start, ...changed } : start;

const isOut = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;

/** The query of `sdk`, which does `taken` once a `setPermissionMode` on it has succeeded. */
const doneOnModeTaken = (sdk: AgentSdk, taken: Deferred.Deferred<void>): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      setPermissionMode: (mode) =>
        Effect.tap(running.setPermissionMode(mode), () => Deferred.succeed(taken, undefined)),
    })),
});

/** The query of `sdk`, noting each answer Claude Code is given to an ask of its own in `given`. */
const notingAnswers = (sdk: AgentSdk, given: Array<PermissionResult | null>): AgentSdk => ({
  ...sdk,
  query: (params) => {
    const { canUseTool } = params.options;
    return sdk.query(
      canUseTool === undefined
        ? params
        : {
            ...params,
            options: {
              ...params.options,
              canUseTool: async (...asked) => {
                const answer = await canUseTool(...asked);
                given.push(answer);
                return answer;
              },
            },
          },
    );
  },
});

/**
 * `plan-approved-accept-edits` with its plan approved in Accept edits, picked during the Turn, and
 * the Turn stopped while Claude Code sets that mode, which waits for `modeTaken`. With `stopHeld`,
 * Claude Code answers the interrupt only once the test delivers its result; else at once (#95).
 */
const stoppedWhileTheModeIsSet = Effect.fnUntraced(function* (stopHeld: boolean) {
  const modeTaken = yield* Deferred.make<void>();
  const modeSetDone = yield* Deferred.make<void>();
  const interrupted = yield* Deferred.make<void>();
  const given: Array<PermissionResult | null> = [];
  const played = noting(
    planApprovedAcceptEdits,
    {},
    {
      beforeSetting: () => Deferred.await(modeTaken),
      ...(stopHeld
        ? { deafToInterrupt: true }
        : { answersInterruptWith: firstResultOf(planApprovedAcceptEdits) }),
    },
  );
  const sdk = signallingInterrupt(
    notingAnswers(doneOnModeTaken(played.sdk, modeSetDone), given),
    interrupted,
  );
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk));
  const sessionId = yield* startSession(client, planApprovedAcceptEdits);
  const { request } = yield* planWaiting(client, sessionId);

  yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
  yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Approve({}) });
  yield* playUntil(client, sessionId, () => played.settingsSet.length === 1);
  yield* client.StopTurn({ sessionId });
  yield* Deferred.await(interrupted);
  return { client, given, modeSetDone, modeTaken, played, sessionId };
});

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
        assert.strictEqual(toldWhileRunning.permissionMode, "askForApproval");
        assert.strictEqual(
          refused._tag === "SendRefused" ? refused.reason : refused._tag,
          "permissionModeChanged",
        );
        assert.include(refused.message, "askForApproval");
        assert.isTrue(turnRuns(afterTheRefusal));
        assert.isUndefined(afterTheRefusal.items.find((item) => item.id === itemId));
        assert.strictEqual(toldBack.permissionMode, "fullAccess");
        assert.strictEqual(
          whole.items.find((item) => item.id === taken)?.turnId,
          whole.turns[0]?.id,
        );
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.settingsSet, []);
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
          const host = yield* hostOn(yield* throwawayDataFolder, played.sdk);
          const client = yield* connect(host);
          const other = yield* connect(host);
          const sessionId = yield* startSession(client, messageIntoTurn);
          yield* untilDeclared(client, sessionId);
          const told = yield* toldTo(other, sessionId);
          yield* send(client, sessionId, startsTheTool);
          yield* playUntil(client, sessionId, toolRunning);

          yield* client.ChangeSessionSettings({ sessionId, ...change });
          const expected = { plan: change.plan ?? false, picks: change.picks ?? {} };
          const toldWhileRunning = yield* toldUntil(
            told,
            (settings) =>
              settings.plan === expected.plan &&
              JSON.stringify(settings.picks) === JSON.stringify(expected.picks),
          );
          const running = yield* wholeOf(client, sessionId);
          const saved = (yield* settingsOf(client, sessionId)).settings;
          const taken = yield* send(client, sessionId, intoTheTurn);
          const whole = yield* playUntil(client, sessionId, turnsEnded(1));

          assert.isTrue(turnRuns(running));
          assert.deepStrictEqual(
            { plan: toldWhileRunning.plan, picks: toldWhileRunning.picks },
            expected,
          );
          assert.deepStrictEqual({ plan: saved.plan, picks: saved.picks }, expected);
          assert.strictEqual(
            whole.items.find((item) => item.id === taken)?.turnId,
            whole.turns[0]?.id,
          );
          assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.settingsSet, []);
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
        assert.deepStrictEqual(played.settingsSet, []);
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
        const setInTheTurn = [...played.settingsSet];
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(turnRuns(running));
        assert.deepStrictEqual(setInTheTurn, []);
        assert.deepStrictEqual(played.settingsSet, [{ setPermissionMode: "plan" }]);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "the Turn after a Model and a thinking level picked while the one before ran is answered on the same query, which is told them before its message",
    () =>
      Effect.gen(function* () {
        const played = noting(secondTurn);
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
        const setInTheTurn = [...played.settingsSet];
        yield* send(client, sessionId, second);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(turnRuns(running));
        assert.deepStrictEqual(setInTheTurn, []);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.happened, [
          { handedIn: first },
          { setModel: "sonnet" },
          { applyFlagSettings: { effortLevel: "low" } },
          { handedIn: second },
        ]);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.end?.reason),
          ["completed", "completed"],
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
        assert.deepStrictEqual(played.settingsSet, []);
      }),
  );

  it.effect(
    "a plan approved after the Permission Mode was changed during its Turn goes on in the new Permission Mode: until Claude Code took it the Turn's mode is not known, then it is the new one, and a message after the old one was picked back is refused; Plan turns off",
    () =>
      Effect.gen(function* () {
        const modeTaken = yield* Deferred.make<void>();
        const played = noting(
          planApprovedAcceptEdits,
          {},
          { beforeSetting: () => Deferred.await(modeTaken) },
        );
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, planApprovedAcceptEdits);
        const { request, waiting } = yield* planWaiting(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
        yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Approve({}) });
        yield* playUntil(client, sessionId, () => played.settingsSet.length === 1);
        const whileSetting = yield* wholeOf(client, sessionId);
        yield* Deferred.succeed(modeTaken, undefined);
        const taken = yield* playUntil(
          client,
          sessionId,
          (whole) =>
            whole.turns[0]?.permissionMode === "acceptEdits" &&
            whole.items.some((item) => item.id === request.id && item.closing !== null),
        );
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const { refused: pickedBack } = yield* sendRefused(client, sessionId, "Go on.");
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));
        const after = (yield* settingsOf(client, sessionId)).settings;

        assert.strictEqual(waiting.turns[0]?.permissionMode, "askForApproval");
        assert.isTrue(turnRuns(whileSetting));
        assert.isNull(whileSetting.turns[0]?.permissionMode);
        assert.isTrue(turnRuns(taken));
        assert.strictEqual(refusalOf(pickedBack), "permissionModeChanged");
        assert.deepStrictEqual(played.settingsSet, [{ setPermissionMode: "acceptEdits" }]);
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.strictEqual(whole.turns[0]?.permissionMode, "acceptEdits");
        assert.strictEqual(
          whole.items.filter((item) => item.content._tag === "HarnessRequest").length,
          1,
        );
        assert.deepStrictEqual([after.permissionMode, after.plan], ["askForApproval", false]);
      }),
  );

  it.effect(
    "a Stop while Claude Code sets the Permission Mode of a plan approved in a mode picked during its Turn, which Claude Code takes before it answers the Stop, hands Claude Code no Allow, leaves the stopped Turn's mode not known, and ends the stream with the Turn",
    () =>
      Effect.gen(function* () {
        const { client, given, modeSetDone, modeTaken, played, sessionId } =
          yield* stoppedWhileTheModeIsSet(true);
        yield* Deferred.succeed(modeTaken, undefined);
        yield* Deferred.await(modeSetDone);
        const beforeTheStopEnds = yield* wholeOf(client, sessionId);
        yield* played.announce(firstResultOf(planApprovedAcceptEdits));
        const whole = yield* playUntil(client, sessionId, () => played.queries().ended === 1);

        assert.isNull(beforeTheStopEnds.turns[0]?.end ?? null);
        assert.strictEqual(whole.turns[0]?.end?.reason, "interrupted");
        assert.lengthOf(whole.turns, 1);
        assert.isNull(whole.turns[0]?.permissionMode);
        assert.deepStrictEqual(played.settingsSet, [{ setPermissionMode: "acceptEdits" }]);
        assert.isFalse(given.some((answer) => answer?.behavior === "allow"));
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 1 });
      }),
  );

  it.effect(
    "a message after a Stop while Claude Code sets the Permission Mode of an approved plan starts its Turn on a new query, not on the one the mode is set on",
    () =>
      Effect.gen(function* () {
        const { client, modeTaken, played, sessionId } = yield* stoppedWhileTheModeIsSet(false);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* send(client, sessionId, "Go on.");
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));
        yield* Deferred.succeed(modeTaken, undefined);

        // The recording has no such query, so the new one fails before it reads the message, and so
        // does the one more it is then handed to.
        assert.deepStrictEqual(
          played.started.map(({ resume }) => resume !== null),
          [false, true, true],
        );
        assert.deepStrictEqual(played.handedIn, [planned]);
        assert.strictEqual(played.queries().ended, 1);
        assert.strictEqual(whole.turns[1]?.permissionMode, "askForApproval");
        assert.deepStrictEqual(played.settingsSet, [{ setPermissionMode: "acceptEdits" }]);
      }),
  );

  it.effect(
    "a plan approved after Full access was picked during its Turn, which Claude Code's process refuses, leaves the Turn's mode not known: a message under Full access is refused, and the plan goes on",
    () =>
      Effect.gen(function* () {
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayDataFolder,
            refusingBypass(replayRecording(planApprovedAcceptEdits)),
          ),
        );
        const sessionId = yield* startSession(client, planApprovedAcceptEdits);
        const { request } = yield* planWaiting(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Approve({}) });
        const approved = yield* playUntil(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === request.id && item.closing === "completed"),
        );
        const { itemId, refused } = yield* sendRefused(client, sessionId, "Go on.");
        const whole = yield* playUntil(client, sessionId, turnsEnded(1));
        const after = (yield* settingsOf(client, sessionId)).settings;

        assert.isTrue(turnRuns(approved));
        assert.isNull(approved.turns[0]?.permissionMode);
        assert.strictEqual(refusalOf(refused), "permissionModeChanged");
        assert.isUndefined(whole.items.find((item) => item.id === itemId));
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.isNull(whole.turns[0]?.permissionMode);
        assert.deepStrictEqual([after.permissionMode, after.plan], ["fullAccess", false]);
      }),
  );

  it.effect(
    "a pick made while a plan is approved, by another Client, is kept beside Plan turned off, and Plan picked on once that Client sees the approval closed stays on",
    () =>
      Effect.gen(function* () {
        const modeTaken = yield* Deferred.make<void>();
        const played = noting(
          planApprovedAcceptEdits,
          {},
          { beforeSetting: () => Deferred.await(modeTaken) },
        );
        const host = yield* hostOn(yield* throwawayDataFolder, played.sdk);
        const client = yield* connect(host);
        const other = yield* connect(host);
        const sessionId = yield* startSession(client, planApprovedAcceptEdits);
        yield* untilDeclared(client, sessionId);
        const { request } = yield* planWaiting(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "acceptEdits" });
        yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Approve({}) });
        yield* playUntil(client, sessionId, () => played.settingsSet.length === 1);
        yield* other.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        const picking = yield* Effect.forkChild(
          other.ChangeSessionSettings({ sessionId, picks: { [thinkingLevelOption]: "low" } }),
        );
        const told = yield* toldTo(other, sessionId);
        yield* Deferred.succeed(modeTaken, undefined);
        yield* Fiber.join(picking);
        yield* playUntil(other, sessionId, (whole) =>
          whole.items.some((item) => item.id === request.id && item.closing !== null),
        );
        yield* other.ChangeSessionSettings({ sessionId, plan: true });
        const ended = yield* playUntil(client, sessionId, turnsEnded(1));
        const after = (yield* settingsOf(client, sessionId)).settings;
        const bothPicks = { [modelOption]: "sonnet", [thinkingLevelOption]: "low" };
        const offOnceApproved = yield* toldUntil(
          told,
          (settings) =>
            settings.permissionMode === "acceptEdits" &&
            !settings.plan &&
            JSON.stringify(settings.picks) === JSON.stringify(bothPicks),
        );
        const onAgain = yield* toldUntil(told, (settings) => settings.plan);

        assert.strictEqual(
          ended.items.find((item) => item.id === request.id)?.closing,
          "completed",
        );
        assert.strictEqual(ended.turns[0]?.end?.reason, "completed");
        assert.isFalse(offOnceApproved.plan);
        assert.deepStrictEqual(onAgain.picks, bothPicks);
        assert.isTrue(after.plan);
      }),
  );
});

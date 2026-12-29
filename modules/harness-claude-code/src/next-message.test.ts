import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { modelOption, SessionItemId, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { SessionId, SettingsChange, WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "./host.ts";
import type { SettableMode } from "./modes.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, recordedSettings, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import { withoutTrust } from "./test-support/adapters.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const secondTurn = "second-turn";
const [first = "", second = ""] = recordedMessages(secondTurn);
const backgroundCommand = "background-command-finished";
const [startsTheCommand = "", meanwhile = ""] = recordedMessages(backgroundCommand);
// Its start-up answer declares Models and thinking levels, which `second-turn` holds none of.
const pickedModel = "picked-model";

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-next-message-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [withoutTrust(claudeCodeAdapter({ sdk }))] });

// The connection's pings and time limits run on real time, as they do in the Window.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

const startSession = (client: HostClient, played: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(played);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

/** Waits until the Harness declared what it can be set to in the Session's folder. */
const untilDeclared = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let step = 0; step <= 600; step += 1) {
    if ((yield* settingsOf(client, sessionId)).declared.options.length > 0) {
      return;
    }
    yield* TestClock.adjust("100 millis");
  }
  return assert.fail("The Harness declared no Harness Options.");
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

const taskOpen = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "BackgroundTask" && item.closing === null);

interface Started {
  readonly resume: string | null;
  readonly permissionMode: unknown;
  readonly bypass: unknown;
  readonly model: unknown;
  readonly effort: unknown;
}

/**
 * The recording played as `playback` says, with the start-up answer of `picked-model`, noting each
 * query's start and each mode set on a running query.
 */
const noting = (recording: string, playback: PlaybackOptions = {}) => {
  const played = replayRecording(recording, playback);
  const started: Array<Started> = [];
  const modesSet: Array<string> = [];
  const sdk: AgentSdk = {
    ...played,
    startUp: replayRecording(pickedModel).startUp,
    query: (params) =>
      Effect.andThen(
        Effect.sync(() =>
          started.push({
            resume: params.options.resume ?? null,
            permissionMode: params.options.permissionMode,
            bypass: params.options.allowDangerouslySkipPermissions,
            model: params.options.model,
            effort: params.options.effort,
          }),
        ),
        Effect.map(played.query(params), (running) => ({
          ...running,
          setPermissionMode: (mode: SettableMode) =>
            Effect.andThen(
              Effect.sync(() => modesSet.push(mode)),
              running.setPermissionMode(mode),
            ),
        })),
      ),
  };
  return { sdk, started, modesSet, queries: played.queries };
};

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

  for (const [switched, plan, mode] of [
    ["on", true, "plan"],
    ["off", false, "default"],
  ] as const) {
    it.effect(
      `Plan switched ${switched} between two Turns is set on the running query before the message, and the Turn is answered on it`,
      () =>
        Effect.gen(function* () {
          // Switched off, the first query starts in Claude Code's plan mode and reports it.
          const played = noting(secondTurn, {
            startedWith: (start, query) =>
              query === 0 && !plan ? { ...start, permissionMode: "plan" } : start,
            edit: (lines, query) => (query === 0 && !plan ? lines.map(inPlanMode) : lines),
          });
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, secondTurn);
          yield* client.ChangeSessionSettings({ sessionId, plan: !plan });
          yield* send(client, sessionId, first);
          yield* playUntil(client, sessionId, turnsEnded(1));

          yield* client.ChangeSessionSettings({ sessionId, plan });
          yield* send(client, sessionId, second);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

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

  for (const [what, change] of [
    ["Permission Mode", { permissionMode: "askForApproval" }],
    ["Model", { picks: { [modelOption]: "sonnet" } }],
  ] as const satisfies ReadonlyArray<readonly [string, SettingsChange]>) {
    it.effect(
      `with a Background Task open, a changed ${what} is saved, and the next message is refused with its reason, is not saved, and no query is started or ended`,
      () =>
        Effect.gen(function* () {
          const played = noting(backgroundCommand);
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, backgroundCommand);
          yield* untilDeclared(client, sessionId);
          yield* send(client, sessionId, startsTheCommand);
          yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

          yield* client.ChangeSessionSettings({ sessionId, ...change });
          const itemId = SessionItemId.make(randomUUID());
          const refused = yield* Effect.flip(
            client.SendMessage({ sessionId, itemId, text: meanwhile }),
          );
          const whole = yield* wholeOf(client, sessionId);

          assert.strictEqual(
            refused._tag === "SendRefused" && refused.reason,
            "backgroundTasksRunning",
          );
          assert.isUndefined(whole.items.find((item) => item.id === itemId));
          assert.strictEqual(whole.turns.length, 1);
          assert.isTrue(taskOpen(whole));
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.modesSet, []);
        }),
    );
  }
});

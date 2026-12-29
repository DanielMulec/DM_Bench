import { modelOption, SessionItemId, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { OptionPicks, SettingsChange } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { AgentSdk } from "./host.ts";
import { pickedOptions } from "./options.ts";
import { readRecording, recordedMessages, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import { recordedOf } from "./replay/recorded.ts";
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
  taskOpen,
  turnsEnded,
  untilDeclared,
  wholeOf,
} from "./test-support/next-message.ts";

const backgroundCommand = "background-command-finished";
const [startsTheCommand = "", meanwhile = ""] = recordedMessages(backgroundCommand);
const secondTurn = "second-turn";
const [, rememberedWord = ""] = recordedMessages(secondTurn);

const isOut = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;

/** The first Turn of the recording, then its command's end, with no Turn after it. */
const endingWithNoTurnAfter: PlaybackOptions = {
  edit: (lines) => {
    const second = lines.flatMap((line, at) => ("in" in line ? [at] : []))[1] ?? lines.length;
    const ends = lines.findIndex((line) => isOut(line, "task_updated"));
    const left = lines.findIndex(
      (line, at) => at > ends && isOut(line, "background_tasks_changed"),
    );
    return [...lines.slice(0, second), ...lines.slice(ends, left + 1)];
  },
};

const atTime = (line: Played, t: number): Played => ("t" in line ? { ...line, t } : line);

/** The recording with Claude Code's first live list of tasks told two seconds after its first Turn. */
const liveTaskToldAfterTheTurn: PlaybackOptions = {
  edit: (lines) => {
    const live = lines.findIndex((line) => isOut(line, "background_tasks_changed"));
    const result = lines.findIndex((line) => "out" in line && line.out.type === "result");
    const told = lines[live];
    const resultLine = lines[result];
    if (told === undefined || resultLine === undefined || !("t" in resultLine)) {
      return lines;
    }
    const rest = lines.filter((_, at) => at !== live);
    const after = rest.indexOf(resultLine) + 1;
    return [...rest.slice(0, after), atTime(told, resultLine.t + 2000), ...rest.slice(after)];
  },
};

/** `endingWithNoTurnAfter`, with its last live list of tasks told five seconds after the task's end. */
const liveListLate: PlaybackOptions = {
  edit: (lines, query) => {
    const ending = endingWithNoTurnAfter.edit?.(lines, query) ?? lines;
    const last = ending.at(-1);
    return last === undefined || !("t" in last)
      ? ending
      : [...ending.slice(0, -1), atTime(last, last.t + 5000)];
  },
};

describe("a change of what a Session is set to while a Background Task is open, in the Claude Code Harness Adapter", () => {
  for (const [what, picks, change] of [
    ["Permission Mode", {}, { permissionMode: "askForApproval" }],
    ["Model set back to Default", { [modelOption]: "sonnet" }, { picks: { [modelOption]: null } }],
    [
      "thinking level set back to Default",
      { [thinkingLevelOption]: "low" },
      { picks: { [thinkingLevelOption]: null } },
    ],
  ] as const satisfies ReadonlyArray<readonly [string, OptionPicks, SettingsChange]>) {
    it.effect(
      `with a Background Task open, a changed ${what} is saved, and the next message is refused with its reason, is not saved, and no query is started or ended`,
      () =>
        Effect.gen(function* () {
          const played = noting(backgroundCommand, {
            startedWith: (start, query) =>
              query === 0 ? { ...start, ...pickedOptions(picks) } : start,
          });
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, backgroundCommand);
          yield* untilDeclared(client, sessionId);
          yield* client.ChangeSessionSettings({ sessionId, picks });
          yield* send(client, sessionId, startsTheCommand);
          yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

          yield* client.ChangeSessionSettings({ sessionId, ...change });
          const saved = (yield* settingsOf(client, sessionId)).settings;
          assert.deepStrictEqual(
            { permissionMode: saved.permissionMode, picks: saved.picks },
            { permissionMode: change.permissionMode ?? "fullAccess", picks: {} },
          );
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
          assert.deepStrictEqual(played.settingsSet, []);
        }),
    );
  }

  for (const [replaced, programReplaced] of [
    ["", false],
    [", also with Claude Code's program on disk replaced,", true],
  ] as const) {
    it.effect(
      `with a Background Task open${replaced} a Model and a thinking level changed to a value are set on the task's process before the message, and the Turn runs there`,
      () =>
        Effect.gen(function* () {
          const played = noting(backgroundCommand);
          const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
          const sessionId = yield* startSession(client, backgroundCommand);
          yield* untilDeclared(client, sessionId);
          yield* send(client, sessionId, startsTheCommand);
          yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

          if (programReplaced) {
            played.replaceProgram();
          }
          yield* client.ChangeSessionSettings({
            sessionId,
            picks: { [modelOption]: "sonnet", [thinkingLevelOption]: "low" },
          });
          yield* send(client, sessionId, meanwhile);
          const whole = yield* playUntil(client, sessionId, turnsEnded(2));

          assert.isTrue(taskOpen(whole));
          assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
          assert.deepStrictEqual(played.happened, [
            { handedIn: startsTheCommand },
            { setModel: "sonnet" },
            { applyFlagSettings: { effortLevel: "low" } },
            { handedIn: meanwhile },
          ]);
          assert.strictEqual(whole.turns[1]?.end?.reason, "completed");
          assert.strictEqual(answersOf(whole).at(-1), "meanwhile");
        }),
    );
  }

  it.effect(
    "with a Background Task open, a message after a change of the Permission Mode is refused; once the task ended, the same message is answered on a new query that resumes the conversation",
    () =>
      Effect.gen(function* () {
        // Recorded resumed queries never follow a task's end, so the new query plays the resumed one
        // of `second-turn`, handed what that recording resumed.
        const background = replayRecording(backgroundCommand, endingWithNoTurnAfter);
        const resumed = replayRecording(secondTurn);
        const recordedResume = recordedOf(readRecording(secondTurn)).queries[1]?.start;
        const resumedFrom: Array<string | undefined> = [];
        const sdk: AgentSdk = {
          ...background,
          query: (params) => {
            if (params.options.resume === undefined) {
              return background.query(params);
            }
            resumedFrom.push(params.options.resume);
            return resumed.query({
              ...params,
              options: {
                ...params.options,
                resume: recordedResume?.resume ?? "",
                resumeSessionAt: recordedResume?.resumeSessionAt ?? "",
              },
            });
          },
        };
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk));
        const sessionId = yield* startSession(client, backgroundCommand);
        yield* send(client, sessionId, startsTheCommand);
        const first = yield* playUntil(
          client,
          sessionId,
          (whole) => turnsEnded(1)(whole) && taskOpen(whole),
        );

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        assert.strictEqual(
          (yield* settingsOf(client, sessionId)).settings.permissionMode,
          "askForApproval",
        );
        const itemId = SessionItemId.make(randomUUID());
        const refused = yield* Effect.flip(
          client.SendMessage({ sessionId, itemId, text: rememberedWord }),
        );
        yield* playUntil(
          client,
          sessionId,
          (whole) => !taskOpen(whole) && whole.turns.every((turn) => turn.end !== null),
        );
        const atTheTaskEnd = background.queries();
        yield* client.SendMessage({ sessionId, itemId, text: rememberedWord });
        const whole = yield* playUntil(
          client,
          sessionId,
          (now) =>
            now.items.some((item) => item.id === itemId) &&
            now.turns.every((turn) => turn.end !== null),
        );

        assert.strictEqual(
          refused._tag === "SendRefused" && refused.reason,
          "backgroundTasksRunning",
        );
        assert.deepStrictEqual(atTheTaskEnd, { started: 1, ended: 0 });
        assert.deepStrictEqual(background.queries(), { started: 1, ended: 1 });
        assert.deepStrictEqual(resumed.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(resumedFrom, [first.turns[0]?.conversation.conversationId]);
        const turn = whole.items.find((item) => item.id === itemId)?.turnId;
        assert.strictEqual(turn, whole.turns.at(-1)?.id);
        assert.strictEqual(whole.turns.at(-1)?.end?.reason, "completed");
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );

  it.effect(
    "a Background Task Claude Code reports live while the program on disk is read keeps the Turn with another Model on its process, with the Model set there",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const read = yield* Deferred.make<void>();
        const played = noting(backgroundCommand, liveTaskToldAfterTheTurn, {
          beforeProgramRead: Effect.andThen(
            Deferred.succeed(reading, undefined),
            Deferred.await(read),
          ),
        });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, played.sdk));
        const sessionId = yield* startSession(client, backgroundCommand);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));

        played.replaceProgram();
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        const sending = yield* Effect.forkChild(Effect.exit(send(client, sessionId, meanwhile)));
        yield* Deferred.await(reading);
        yield* TestClock.adjust("3 seconds");
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        yield* Deferred.succeed(read, undefined);
        const sent = yield* Fiber.join(sending);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isTrue(sent._tag === "Success");
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 0 });
        assert.deepStrictEqual(played.settingsSet, [{ setModel: "sonnet" }]);
        assert.strictEqual(answersOf(whole).at(-1), "meanwhile");
      }),
  );

  it.effect(
    "a task whose end Claude Code told, before its live list follows, runs no more: a Turn with another Model on a replaced program runs on a new query",
    () =>
      Effect.gen(function* () {
        const played = noting(backgroundCommand, liveListLate);
        const resumed = replayRecording(secondTurn);
        const recordedResume = recordedOf(readRecording(secondTurn)).queries[1]?.start;
        const resumedWith: Array<string | undefined> = [];
        const sdk: AgentSdk = {
          ...played.sdk,
          query: (params) => {
            if (params.options.resume === undefined) {
              return played.sdk.query(params);
            }
            const { allowDangerouslySkipPermissions: _bypass, model, ...options } = params.options;
            resumedWith.push(model);
            return resumed.query({
              ...params,
              options: {
                ...options,
                permissionMode: "default",
                resume: recordedResume?.resume ?? "",
                resumeSessionAt: recordedResume?.resumeSessionAt ?? "",
              },
            });
          },
        };
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, sdk));
        const sessionId = yield* startSession(client, backgroundCommand);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (whole) => turnsEnded(1)(whole) && taskOpen(whole));
        yield* playUntil(client, sessionId, (whole) => !taskOpen(whole));

        played.replaceProgram();
        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        yield* send(client, sessionId, rememberedWord);
        const whole = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(played.settingsSet, []);
        assert.deepStrictEqual(played.queries(), { started: 1, ended: 1 });
        assert.deepStrictEqual(resumedWith, ["sonnet"]);
        assert.strictEqual(whole.turns.at(-1)?.end?.reason, "completed");
        assert.strictEqual(answersOf(whole).at(-1), "teapot");
      }),
  );
});

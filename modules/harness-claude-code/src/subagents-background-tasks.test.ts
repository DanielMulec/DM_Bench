import type { HostClient } from "@dm-bench/core/client";
import { BackgroundTask } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem } from "@dm-bench/core/shapes";
import { rowOf } from "@dm-bench/core/test-requests";
import { assert, describe, it } from "@effect/vitest";
import { Clock, DateTime, Effect } from "effect";

import type { AgentSdk } from "./host.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import { playUntilHeld } from "./test-support/followed-sessions.ts";
import type { Held } from "./test-support/followed-sessions.ts";
import {
  connect,
  hostOn,
  send,
  startSession,
  throwawayDataFolder,
  untilDeclared,
} from "./test-support/next-message.ts";

const outlivesItsSubagent = "subagents-background-command";
const stoppedOnItsRow = "subagents-background-command-stopped";
const stoppedWithItsSubagent = "subagent-stopped-with-its-command";
const ofEachKind = "subagents-tasks-of-each-kind";

const stopsNoted = (sdk: AgentSdk) => {
  const stopped: Array<string> = [];
  const noting: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        stopTask: (taskId: string) =>
          Effect.suspend(() => {
            stopped.push(taskId);
            return running.stopTask(taskId);
          }),
      })),
  };
  return { noting, stopped };
};

const started = Effect.fnUntraced(function* (played: string, edited: PlaybackOptions = {}) {
  const { noting, stopped } = stopsNoted(replayRecording(played, edited));
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, noting));
  const sessionId = yield* startSession(client, played);
  yield* untilDeclared(client, sessionId);
  yield* client.ChangeSessionSettings({ sessionId, picks: recordedSettings(played).picks });
  const sentAt = yield* Clock.currentTimeMillis;
  yield* send(client, sessionId, recordedMessages(played)[0] ?? "");
  return { client, sentAt, sessionId, stopped };
});

const taskIn = (held: Held, title: string): SessionItem | undefined =>
  held.items.find(
    ({ content }) => content._tag === "BackgroundTask" && content.title.startsWith(title),
  );

const titlesIn = (held: Held) =>
  held.items.flatMap(({ content }) => (content._tag === "BackgroundTask" ? [content.title] : []));

const callIn = (held: Held, asked: string) =>
  held.items.find(({ content }) => content._tag === "ToolCall" && content.asked === asked);

const contentIn = (held: Held, title: string): BackgroundTask => {
  const content = taskIn(held, title)?.content;
  return content?._tag === "BackgroundTask" ? content : assert.fail(`No task is titled ${title}.`);
};

const startingCallIn = (held: Held, title: string) =>
  contentIn(held, title).toolCall ?? assert.fail(`The task titled ${title} names no tool call.`);

const startedByIn = (held: Held, title: string) => {
  const subagent = taskIn(held, title)?.subagent ?? null;
  return subagent === null ? null : { id: subagent.id, parent: subagent.parent };
};

const isOver = (held: Held, title: string) => (taskIn(held, title)?.closing ?? null) !== null;

const noTurnRuns = (held: Held) => held.turns.every(({ end }) => end !== null);

const stopTask = (client: HostClient, sessionId: SessionId, held: Held, title: string) => {
  const id = taskIn(held, title)?.id ?? assert.fail(`No task is titled ${title}.`);
  return client.StopBackgroundTask({ sessionId, itemId: id });
};

const startsIn = (played: string) =>
  readRecording(played).flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "task_started"
      ? [{ t: entry.t, id: entry.out.task_id, title: entry.out.description }]
      : [],
  );

const startIn = (played: string, title: string) =>
  startsIn(played).find((start) => start.title === title) ??
  assert.fail(`The recording starts no task titled ${title}.`);

const namingAsItsSubagent = (title: string, named: string | undefined): PlaybackOptions => ({
  edit: (lines) =>
    lines.map((line) => {
      if (
        !("out" in line) ||
        line.out.type !== "system" ||
        line.out.subtype !== "task_started" ||
        line.out.description !== title
      ) {
        return line;
      }
      const { parent_task_id: _, ...out } = line.out;
      return { ...line, out: named === undefined ? out : { ...out, parent_task_id: named } };
    }),
});

describe("a Background Task a subagent started, in the Claude Code Harness Adapter", () => {
  it.effect(
    "is reported with its kind, title and owner in the Turn that owner belongs to, also when it starts after that Turn's end, and a command the subagent waits for is not",
    () =>
      Effect.gen(function* () {
        const { client, sentAt, sessionId } = yield* started(outlivesItsSubagent);
        const turnOver = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 1 && noTurnRuns(held),
        );
        const held = yield* playUntilHeld(client, sessionId, (now) =>
          isOver(now, "Check the folder"),
        );

        assert.deepStrictEqual(titlesIn(turnOver), ["Check the folder"]);
        assert.deepStrictEqual(titlesIn(held), ["Check the folder", "Watch the build"]);
        assert.deepStrictEqual(
          contentIn(held, "Watch the build"),
          new BackgroundTask({
            kind: "command",
            title: "Watch the build",
            asked: "sleep 15",
            toolCall: callIn(held, "sleep 15")?.id ?? null,
            activity: null,
            endLine: null,
            ranForMillis: null,
            startedAt: DateTime.makeUnsafe(
              sentAt + startIn(outlivesItsSubagent, "Watch the build").t,
            ),
          }),
        );
        assert.deepStrictEqual(startedByIn(held, "Watch the build"), {
          id: startingCallIn(held, "Check the folder"),
          parent: null,
        });
        assert.isNull(startedByIn(held, "Check the folder"));
        assert.strictEqual(taskIn(held, "Watch the build")?.turnId, held.turns[0]?.id);
        assert.strictEqual(callIn(held, "sleep 3")?.closing, "completed");
      }),
  );

  it.effect(
    "stays open once its subagent has ended, with the Session's row at working, and closes with Claude Code's line when it ends itself; the Turn Claude Code starts then names the subagent",
    () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* started(outlivesItsSubagent);
        const outlived = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 2 && noTurnRuns(held),
        );
        const row = yield* rowOf(client, sessionId);
        const over = yield* playUntilHeld(client, sessionId, (held) =>
          isOver(held, "Watch the build"),
        );
        const rowAfter = yield* rowOf(client, sessionId);
        const named = yield* playUntilHeld(client, sessionId, (held) => held.turns.length === 3);

        assert.strictEqual(taskIn(outlived, "Check the folder")?.closing, "completed");
        assert.isNull(taskIn(outlived, "Watch the build")?.closing);
        assert.strictEqual(row?.state, "working");
        assert.strictEqual(taskIn(over, "Watch the build")?.closing, "completed");
        assert.strictEqual(
          contentIn(over, "Watch the build").endLine,
          'Background command "Watch the build" completed (exit code 0)',
        );
        assert.strictEqual(contentIn(over, "Watch the build").ranForMillis, 15_018);
        assert.strictEqual(rowAfter?.state, "idle");
        assert.strictEqual(
          named.turns[2]?.harnessStarted?.task,
          taskIn(named, "Check the folder")?.id,
        );
      }),
  );

  it.effect(
    "takes its own Stop to Claude Code once its subagent has ended, and closes as interrupted",
    () =>
      Effect.gen(function* () {
        const { client, sessionId, stopped } = yield* started(stoppedOnItsRow);
        const open = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 1 && noTurnRuns(held),
        );
        yield* stopTask(client, sessionId, open, "Watch the build");
        const held = yield* playUntilHeld(client, sessionId, (now) =>
          isOver(now, "Watch the build"),
        );

        assert.strictEqual(taskIn(open, "Check the folder")?.closing, "completed");
        assert.isNull(taskIn(open, "Watch the build")?.closing);
        assert.deepStrictEqual(stopped, [startIn(stoppedOnItsRow, "Watch the build").id]);
        assert.strictEqual(taskIn(held, "Watch the build")?.closing, "interrupted");
      }),
  );

  it.effect(
    "a Stop on the subagent hands Claude Code that one alone; the command Claude Code ends with it closes as interrupted, and the main agent's own goes on",
    () =>
      Effect.gen(function* () {
        const { client, sessionId, stopped } = yield* started(stoppedWithItsSubagent);
        const open = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 1 && noTurnRuns(held),
        );
        yield* stopTask(client, sessionId, open, "Find the flaky tests");
        const held = yield* playUntilHeld(client, sessionId, (now) =>
          isOver(now, "Run the tests in watch mode"),
        );

        assert.deepStrictEqual(titlesIn(open), [
          "Find the flaky tests",
          "Start the preview server",
          "Run the tests in watch mode",
        ]);
        assert.isNull(startedByIn(open, "Start the preview server"));
        assert.deepStrictEqual(stopped, [
          startIn(stoppedWithItsSubagent, "Find the flaky tests").id,
        ]);
        assert.strictEqual(taskIn(held, "Find the flaky tests")?.closing, "interrupted");
        assert.strictEqual(taskIn(held, "Run the tests in watch mode")?.closing, "interrupted");
        assert.strictEqual(contentIn(held, "Run the tests in watch mode").ranForMillis, 5671);
        assert.isNull(taskIn(held, "Start the preview server")?.closing);
      }),
  );

  it.effect("ends as interrupted with everything else when the Turn is stopped", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* started(stoppedWithItsSubagent);
      const running = yield* playUntilHeld(
        client,
        sessionId,
        (held) => taskIn(held, "Run the tests in watch mode") !== undefined,
      );
      yield* client.StopTurn({ sessionId });
      const held = yield* playUntilHeld(client, sessionId, (now) =>
        titlesIn(running).every((title) => isOver(now, title)),
      );

      assert.isFalse(noTurnRuns(running));
      assert.deepStrictEqual(
        titlesIn(held).map((title) => taskIn(held, title)?.closing),
        ["interrupted", "interrupted", "interrupted"],
      );
      assert.strictEqual((yield* rowOf(client, sessionId))?.state, "idle");
    }),
  );

  it.effect(
    "a watch and a subagent of a subagent are each reported as what they are; the subagent's subagent, with its activity and its work, goes on when its owner is stopped, until its own Stop",
    () =>
      Effect.gen(function* () {
        const { client, sessionId, stopped } = yield* started(ofEachKind);
        const open = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 1 && noTurnRuns(held),
        );
        yield* stopTask(client, sessionId, open, "Start three things");
        const ownerStopped = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 2 && noTurnRuns(held) && isOver(held, "quiet watch"),
        );
        yield* stopTask(client, sessionId, ownerStopped, "Sleep a while");
        const told = yield* playUntilHeld(client, sessionId, (now) => now.turns.length === 3);
        const held = yield* playUntilHeld(
          client,
          sessionId,
          (now) => now.turns.length === 3 && noTurnRuns(now),
        );

        const owner = startingCallIn(open, "Start three things");
        const inner = contentIn(open, "Sleep a while");
        assert.deepStrictEqual(
          titlesIn(open).map((title) => [
            title,
            contentIn(open, title).kind,
            startedByIn(open, title),
          ]),
          [
            ["Start three things", "subagent", null],
            ["Sleep a while", "subagent", { id: owner, parent: null }],
            ["quiet watch", "watch", { id: owner, parent: null }],
          ],
        );
        assert.strictEqual(inner.activity, "Running Sleep for 200 seconds");
        assert.deepStrictEqual(
          [callIn(open, "sleep 200")?.subagent?.id, callIn(open, "sleep 200")?.subagent?.parent],
          [inner.toolCall, owner],
        );
        assert.strictEqual(taskIn(ownerStopped, "Start three things")?.closing, "interrupted");
        assert.isNotNull(callIn(ownerStopped, "sleep 30")?.closing);
        assert.strictEqual(taskIn(ownerStopped, "quiet watch")?.closing, "interrupted");
        assert.isNull(taskIn(ownerStopped, "Sleep a while")?.closing);
        assert.isNull(callIn(ownerStopped, "sleep 200")?.closing);
        assert.deepStrictEqual(stopped, [
          startIn(ofEachKind, "Start three things").id,
          startIn(ofEachKind, "Sleep a while").id,
        ]);
        assert.strictEqual(taskIn(held, "Sleep a while")?.closing, "interrupted");
        assert.isNotNull(callIn(held, "sleep 200")?.closing);
        assert.strictEqual(told.turns[2]?.harnessStarted?.task, taskIn(held, "Sleep a while")?.id);
      }),
  );

  it.effect("the subagent Claude Code names on it goes before the one whose tool call it is", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* started(
        ofEachKind,
        namingAsItsSubagent("quiet watch", startIn(ofEachKind, "Sleep a while").id),
      );
      const held = yield* playUntilHeld(
        client,
        sessionId,
        (now) => taskIn(now, "quiet watch") !== undefined,
      );

      assert.deepStrictEqual(startedByIn(held, "quiet watch"), {
        id: startingCallIn(held, "Sleep a while"),
        parent: startingCallIn(held, "Start three things"),
      });
    }),
  );

  it.effect.each([
    ["none", undefined],
    ["one it never told of", "a-task-nobody-knows"],
  ] as const)(
    "the subagent whose tool call it is owns it where Claude Code names %s",
    ([, named]) =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* started(
          ofEachKind,
          namingAsItsSubagent("quiet watch", named),
        );
        const held = yield* playUntilHeld(
          client,
          sessionId,
          (now) => taskIn(now, "quiet watch") !== undefined,
        );

        assert.deepStrictEqual(startedByIn(held, "quiet watch"), {
          id: startingCallIn(held, "Start three things"),
          parent: null,
        });
      }),
  );
});

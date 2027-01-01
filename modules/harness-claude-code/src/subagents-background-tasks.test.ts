import type { HostClient } from "@dm-bench/core/client";
import { BackgroundTask } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem } from "@dm-bench/core/shapes";
import { rowOf } from "@dm-bench/core/test-requests";
import { assert, describe, it } from "@effect/vitest";
import { Clock, DateTime, Deferred, Effect } from "effect";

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

const answeringTheFirstStopLate = (sdk: AgentSdk) => {
  const gate = Deferred.makeUnsafe<void>();
  let stops = 0;
  const late: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        stopTask: (taskId: string) =>
          Effect.suspend(() => {
            stops += 1;
            return Effect.andThen(
              running.stopTask(taskId),
              stops === 1 ? Deferred.await(gate) : Effect.void,
            );
          }),
      })),
  };
  return { late, answer: Deferred.succeed(gate, undefined) };
};

const startedOn = Effect.fnUntraced(function* (played: string, sdk: AgentSdk) {
  const { noting, stopped } = stopsNoted(sdk);
  const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, noting));
  const sessionId = yield* startSession(client, played);
  yield* untilDeclared(client, sessionId);
  yield* client.ChangeSessionSettings({ sessionId, picks: recordedSettings(played).picks });
  const sentAt = yield* Clock.currentTimeMillis;
  yield* send(client, sessionId, recordedMessages(played)[0] ?? "");
  return { client, sentAt, sessionId, stopped };
});

const started = (played: string, edited: PlaybackOptions = {}) =>
  startedOn(played, replayRecording(played, edited));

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

const ownedBy = <Task extends { readonly parent_task_id?: string }>(
  { parent_task_id: _, ...task }: Task,
  named: string | undefined,
) => (named === undefined ? task : { ...task, parent_task_id: named });

const namingAsItsSubagent = (
  title: string,
  named: { readonly atItsStart: string | undefined; readonly onTheLiveList: string | undefined },
): PlaybackOptions => ({
  edit: (lines) =>
    lines.map((line) => {
      if (!("out" in line) || line.out.type !== "system") {
        return line;
      }
      const { out } = line;
      switch (out.subtype) {
        case "task_started":
          return out.description === title
            ? { ...line, out: ownedBy(out, named.atItsStart) }
            : line;
        case "background_tasks_changed": {
          const tasks = out.tasks.map((task) =>
            task.description === title ? ownedBy(task, named.onTheLiveList) : task,
          );
          return { ...line, out: { ...out, tasks } };
        }
        default:
          return line;
      }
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
    "stays open once its subagent has ended, with the Session's row at working, and closes with Claude Code's line when it ends itself; the subagent Claude Code wakes then runs again in its own Turn until it ends, and the Turn after it names it",
    () =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* started(outlivesItsSubagent);
        const outlived = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 2 && noTurnRuns(held),
        );
        const row = yield* rowOf(client, sessionId);
        const over = yield* playUntilHeld(
          client,
          sessionId,
          (held) => isOver(held, "Watch the build") && !isOver(held, "Check the folder"),
        );
        const rowWhileWoken = yield* rowOf(client, sessionId);
        const named = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 3 && noTurnRuns(held),
        );
        const rowAfter = yield* rowOf(client, sessionId);

        assert.strictEqual(taskIn(outlived, "Check the folder")?.closing, "completed");
        assert.isNull(taskIn(outlived, "Watch the build")?.closing);
        assert.strictEqual(row?.state, "working");
        assert.strictEqual(taskIn(over, "Watch the build")?.closing, "completed");
        assert.strictEqual(
          contentIn(over, "Watch the build").endLine,
          'Background command "Watch the build" completed (exit code 0)',
        );
        assert.strictEqual(contentIn(over, "Watch the build").ranForMillis, 15_018);
        assert.isTrue(noTurnRuns(over));
        assert.isNull(taskIn(over, "Check the folder")?.closing);
        assert.strictEqual(taskIn(over, "Check the folder")?.turnId, over.turns[0]?.id);
        assert.strictEqual(
          contentIn(over, "Check the folder").asked,
          contentIn(outlived, "Check the folder").asked,
        );
        assert.strictEqual(rowWhileWoken?.state, "working");
        assert.strictEqual(taskIn(named, "Check the folder")?.closing, "completed");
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

  it.effect(
    "its own Stop, asked while Claude Code has not answered its subagent's, is not handed over once Claude Code has ended it with that subagent, and the Stop after it is",
    () =>
      Effect.gen(function* () {
        const { answer, late } = answeringTheFirstStopLate(replayRecording(stoppedWithItsSubagent));
        const { client, sessionId, stopped } = yield* startedOn(stoppedWithItsSubagent, late);
        const open = yield* playUntilHeld(
          client,
          sessionId,
          (held) => held.turns.length === 1 && noTurnRuns(held),
        );
        yield* stopTask(client, sessionId, open, "Find the flaky tests");
        yield* stopTask(client, sessionId, open, "Run the tests in watch mode");
        yield* stopTask(client, sessionId, open, "Start the preview server");
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        const whileTheFirstWaits = [...stopped];
        yield* playUntilHeld(client, sessionId, (now) =>
          isOver(now, "Run the tests in watch mode"),
        );
        const onceItEnded = [...stopped];
        yield* answer;
        yield* playUntilHeld(client, sessionId, (now) => isOver(now, "Start the preview server"));

        const subagent = startIn(stoppedWithItsSubagent, "Find the flaky tests").id;
        assert.deepStrictEqual(whileTheFirstWaits, [subagent]);
        assert.deepStrictEqual(onceItEnded, [subagent]);
        assert.deepStrictEqual(stopped, [
          subagent,
          startIn(stoppedWithItsSubagent, "Start the preview server").id,
        ]);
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
        assert.strictEqual(callIn(ownerStopped, "sleep 30")?.closing, "failed");
        assert.strictEqual(taskIn(ownerStopped, "quiet watch")?.closing, "interrupted");
        assert.isNull(taskIn(ownerStopped, "Sleep a while")?.closing);
        assert.isNull(callIn(ownerStopped, "sleep 200")?.closing);
        assert.deepStrictEqual(stopped, [
          startIn(ofEachKind, "Start three things").id,
          startIn(ofEachKind, "Sleep a while").id,
        ]);
        assert.strictEqual(taskIn(held, "Sleep a while")?.closing, "interrupted");
        assert.strictEqual(callIn(held, "sleep 200")?.closing, "failed");
        assert.strictEqual(told.turns[2]?.harnessStarted?.task, taskIn(held, "Sleep a while")?.id);
      }),
  );

  it.effect.each([
    ["at its start, whatever its live list says", "Sleep a while", "Start three things"],
    ["on its live list alone", undefined, "Sleep a while"],
  ] as const)(
    "the subagent Claude Code names %s goes before the one whose tool call it is",
    ([, atItsStart, onTheLiveList]) =>
      Effect.gen(function* () {
        const { client, sessionId } = yield* started(
          ofEachKind,
          namingAsItsSubagent("quiet watch", {
            atItsStart: atItsStart && startIn(ofEachKind, atItsStart).id,
            onTheLiveList: startIn(ofEachKind, onTheLiveList).id,
          }),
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
          namingAsItsSubagent("quiet watch", { atItsStart: named, onTheLiveList: named }),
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

  it.effect("a subagent Claude Code names as its own owner is the main agent's", () =>
    Effect.gen(function* () {
      const itself = startIn(ofEachKind, "Start three things").id;
      const { client, sessionId } = yield* started(
        ofEachKind,
        namingAsItsSubagent("Start three things", { atItsStart: itself, onTheLiveList: itself }),
      );
      const held = yield* playUntilHeld(
        client,
        sessionId,
        (now) => taskIn(now, "Start three things") !== undefined,
      );

      assert.isNull(startedByIn(held, "Start three things"));
    }),
  );
});

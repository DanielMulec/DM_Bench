/**
 * A background command that outlives its Turn, through a real Host on a throwaway Data Folder
 * with the Claude Code Harness Adapter and a recording of the real Claude Code: the query stays
 * open while Claude Code's set of live tasks is not empty, a message sent meanwhile starts a Turn
 * on it, the command's end closes its Background Task and Claude Code's own Turn for its notice
 * is saved without a user message, and the process ends after the wait for that Turn.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { BackgroundTask, modelOption, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionRow, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Exit, FileSystem, Option, Queue, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";
import type { Playback, PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const recording = "background-command-finished";
const [startsTheCommand = "", meanwhile = ""] = recordedMessages(recording);

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-background-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [claudeCodeAdapter({ sdk })] });

// The connection's pings and time limits run on real time, as they do in the Window.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenSession({ sessionId }).pipe(Stream.runHead), Option.getOrThrow);

const rowOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenList().pipe(Stream.runHead), (head): SessionRow | undefined =>
    Option.isSome(head) && head.value._tag === "WholeList"
      ? head.value.projects.flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
      : undefined,
  );

const startSession = (client: HostClient) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(recording);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

interface Held {
  readonly items: ReadonlyArray<SessionItem>;
  readonly turns: ReadonlyArray<NonNullable<SessionUpdate["turns"]>[number]>;
}

const heldOf = (updates: ReadonlyArray<SessionUpdate>): Held => ({
  items: [...new Map(updates.flatMap((u) => u.items).map((item) => [item.id, item])).values()],
  turns: [...new Map(updates.flatMap((u) => u.turns).map((turn) => [turn.id, turn])).values()],
});

/**
 * Follows the Session, moving the clock in steps of 100 milliseconds until `until` holds for
 * what it holds of the Session, at most a minute of the clock.
 */
const playUntil = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (held: Held) => boolean,
) {
  const queue = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(queue, update)),
    Effect.forkScoped,
  );
  const received: Array<SessionUpdate> = [];
  const takeUpTo = Effect.fnUntraced(function* (number: number) {
    while (received.length === 0 || numberOf(received.at(-1) ?? received[0]!) < number) {
      received.push(yield* Queue.take(queue));
    }
  });
  const newest = Effect.map(wholeOf(client, sessionId), numberOf);
  yield* takeUpTo(yield* newest);
  for (let step = 0; !until(heldOf(received)); step += 1) {
    if (step > 600) {
      return yield* Effect.die(new Error("The Session did not come to the state awaited."));
    }
    yield* TestClock.adjust("100 millis");
    yield* takeUpTo(yield* newest);
  }
  return heldOf(received);
}, Effect.scoped);

const present = <A>(value: A | undefined): A =>
  value === undefined ? assert.fail("What the test reads is not there.") : value;

/**
 * Makes round trips to the Host until the playback has seen `ended` of its queries ended, at
 * most a thousand; how many it started and ended then.
 */
const queriesOnceEnded = Effect.fnUntraced(function* (
  client: HostClient,
  playback: Playback,
  ended: number,
) {
  for (let asked = 0; asked < 1000 && playback.queries().ended < ended; asked += 1) {
    yield* client.DescribeHost();
  }
  return playback.queries();
});

const tasksIn = (held: Held) => held.items.filter((item) => item.content._tag === "BackgroundTask");

const turnsEnded = (count: number) => (held: Held) =>
  held.turns.length >= count && held.turns.slice(0, count).every((turn) => turn.end !== null);

const taskClosed = (held: Held) => tasksIn(held).some((task) => task.closing !== null);

const userMessagesOf = (held: Held, turnId: string | undefined) =>
  held.items.filter((item) => item.turnId === turnId && item.content._tag === "UserMessage");

const answerOf = (held: Held, turnId: string | undefined) =>
  held.items
    .filter((item) => item.turnId === turnId && item.content._tag === "AnswerText")
    .map((item) => (item.content._tag === "AnswerText" ? item.content.text : ""))
    .join("");

const isLiveSet = (line: Played, empty: boolean) =>
  "out" in line &&
  line.out.type === "system" &&
  line.out.subtype === "background_tasks_changed" &&
  (line.out.tasks.length === 0) === empty;

const isTaskEnd = (line: Played) =>
  "out" in line &&
  line.out.type === "system" &&
  (line.out.subtype === "task_updated" ||
    line.out.subtype === "task_notification" ||
    isLiveSet(line, true));

/** The recording up to the command's end, with Claude Code's own Turn for its notice held back. */
const withoutTheNoticeTurn: PlaybackOptions = {
  edit: (lines) => lines.slice(0, lines.findIndex((line) => isLiveSet(line, true)) + 1),
  waitsAtItsEnd: true,
};

/**
 * The recording with the command ending sooner, right after the first Turn's result and before
 * the second message, and with no Turn of Claude Code's own for its notice, as when the user's
 * message overtook it.
 */
const endingBeforeTheSecondMessage: PlaybackOptions = {
  edit: (lines) => {
    const ends = lines.filter(isTaskEnd);
    const second = lines.flatMap((line, place) => ("in" in line ? [place] : []))[1] ?? 0;
    const before = lines.slice(0, second).filter((line) => !isTaskEnd(line));
    const at = Math.max(...before.map((line) => ("t" in line ? line.t : 0)));
    const after = lines.slice(second, lines.findIndex(isTaskEnd));
    return [...before, ...ends.map((line) => ({ ...line, t: at + 1 })), ...after];
  },
  waitsAtItsEnd: true,
};

/**
 * The recording with Claude Code giving no result for the second message's Turn once it was
 * interrupted, as one that does not answer the stop: its Turn's lines after its start are left
 * out, and the command ends later as recorded.
 */
const stoppedWithoutAResult: PlaybackOptions = {
  edit: (lines) => {
    const second = lines.flatMap((line, place) => ("in" in line ? [place] : []))[1] ?? 0;
    const begun = lines.findIndex(
      (line, place) =>
        place > second &&
        "out" in line &&
        line.out.type === "system" &&
        line.out.subtype === "init",
    );
    const at = lines[begun];
    const interrupt: Played = {
      t: (at !== undefined && "t" in at ? at.t : 0) + 1,
      call: "interrupt",
    };
    return [...lines.slice(0, begun + 1), interrupt, ...lines.slice(lines.findIndex(isTaskEnd))];
  },
};

const recordedSummary = readRecording(recording).flatMap((entry) =>
  "out" in entry && entry.out.type === "system" && entry.out.subtype === "task_notification"
    ? [entry.out.summary]
    : [],
)[0];

describe("a background command in the Claude Code Harness Adapter", () => {
  it.effect(
    "outlives its Turn: the Turn ends, its Background Task stays open in that Turn, and the Session's row still says working",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        const held = yield* playUntil(client, sessionId, turnsEnded(1));
        const row = yield* rowOf(client, sessionId);

        const [turn] = held.turns;
        assert.strictEqual(turn?.end?.reason, "completed");
        const [task] = tasksIn(held);
        const bash = held.items.find((item) => item.content._tag === "ToolCall");
        assert.strictEqual(task?.turnId, turn?.id);
        assert.isNull(task?.closing);
        assert.deepStrictEqual(
          task?.content,
          new BackgroundTask({
            kind: "command",
            title: "Run sleep 8 in background",
            asked: "sleep 8",
            toolCall: bash?.id ?? null,
            activity: null,
            endLine: null,
            ranForMillis: null,
          }),
        );
        assert.strictEqual(bash?.closing, "completed");
        assert.strictEqual(row?.state, "working");
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a message sent while the command runs and no Turn does starts a Turn on the open stream, on the same process and conversation, and is answered",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        const itemId = yield* send(client, sessionId, meanwhile);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));
        const row = yield* rowOf(client, sessionId);

        const [first, second] = held.turns;
        assert.strictEqual(second?.end?.reason, "completed");
        assert.deepStrictEqual(second?.conversation, first?.conversation);
        assert.deepStrictEqual(
          userMessagesOf(held, second?.id).map((item) => [item.id, item.closing]),
          [[itemId, "completed"]],
        );
        assert.strictEqual(answerOf(held, second?.id), "meanwhile");
        assert.isNull(tasksIn(held)[0]?.closing);
        assert.strictEqual(row?.state, "working");
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "when the command ends, its Background Task closes as completed with Claude Code's line, the Turn Claude Code starts by itself is saved without a user message and names the task, and its end ends the process",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, meanwhile);
        const held = yield* playUntil(client, sessionId, turnsEnded(3));
        const row = yield* rowOf(client, sessionId);

        const first = present(held.turns[0]);
        const third = present(held.turns[2]);
        const task = present(tasksIn(held)[0]);
        assert.strictEqual(task.closing, "completed");
        assert.strictEqual(task.turnId, first.id);
        assert.strictEqual(
          task.content._tag === "BackgroundTask" && task.content.endLine,
          recordedSummary,
        );
        assert.deepStrictEqual(third.harnessStarted?.task, task.id);
        assert.isNull(first.harnessStarted);
        assert.strictEqual(third.end?.reason, "completed");
        assert.deepStrictEqual(third.conversation, first.conversation);
        assert.deepStrictEqual(userMessagesOf(held, third.id), []);
        assert.include(answerOf(held, third.id), "sleep 8");
        assert.strictEqual(row?.state, "idle");
        assert.strictEqual(row?.turnEnd?.turn, third.id);
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 1 });
      }),
  );

  it.effect("a Turn Claude Code started by itself can be stopped, and ends as interrupted", () =>
    Effect.gen(function* () {
      const playback = replayRecording(recording);
      const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
      const sessionId = yield* startSession(client);
      yield* send(client, sessionId, startsTheCommand);
      yield* playUntil(client, sessionId, turnsEnded(1));
      yield* send(client, sessionId, meanwhile);
      yield* playUntil(client, sessionId, (held) => held.turns.length === 3);
      yield* client.StopTurn({ sessionId });
      const held = yield* playUntil(client, sessionId, turnsEnded(3));

      assert.strictEqual(held.turns[2]?.end?.reason, "interrupted");
      assert.deepStrictEqual(playback.queries(), { started: 1, ended: 1 });
    }),
  );

  it.effect(
    "after the command ended, the process ends once the clock passes the wait for Claude Code's own Turn, and meanwhile the row no longer says working",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, withoutTheNoticeTurn);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, meanwhile);
        yield* playUntil(client, sessionId, (held) => turnsEnded(2)(held) && taskClosed(held));
        const rowInTheWait = yield* rowOf(client, sessionId);

        yield* TestClock.adjust(Duration.subtract(Duration.seconds(10), Duration.millis(200)));
        const before = playback.queries();
        yield* TestClock.adjust("300 millis");
        const after = yield* queriesOnceEnded(client, playback, 1);
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(rowInTheWait?.state, "idle");
        assert.deepStrictEqual(before, { started: 1, ended: 0 });
        assert.deepStrictEqual(after, { started: 1, ended: 1 });
        assert.strictEqual(whole.turns.length, 2);
      }),
  );

  it.effect(
    "a message sent within the wait, with the Model and thinking level the process started with, is answered on the open stream and ends the wait",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, endingBeforeTheSecondMessage);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (held) => turnsEnded(1)(held) && taskClosed(held));
        yield* TestClock.adjust("5 seconds");
        yield* send(client, sessionId, meanwhile);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(held.turns[1]?.end?.reason, "completed");
        assert.strictEqual(answerOf(held, held.turns[1]?.id), "meanwhile");
        assert.deepStrictEqual(held.turns[1]?.conversation, held.turns[0]?.conversation);
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
      }),
  );

  it.effect("a change of the Model within the wait ends the process at once", () =>
    Effect.gen(function* () {
      const playback = replayRecording(recording, endingBeforeTheSecondMessage);
      const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
      const sessionId = yield* startSession(client);
      yield* send(client, sessionId, startsTheCommand);
      yield* playUntil(client, sessionId, (held) => turnsEnded(1)(held) && taskClosed(held));
      const before = playback.queries();

      yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
      yield* client.DescribeHost();

      assert.deepStrictEqual(before, { started: 1, ended: 0 });
      assert.deepStrictEqual(playback.queries(), { started: 1, ended: 1 });
    }),
  );

  it.effect(
    "a name is not written into the Harness Conversation while the stream is open, and is written after its end",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* client.RenameSession({ sessionId, title: "Waiting on a sleep" });
        yield* send(client, sessionId, meanwhile);
        yield* playUntil(client, sessionId, turnsEnded(2));
        const whileOpen = playback.names.filter((name) => name.how === "written");

        yield* playUntil(client, sessionId, turnsEnded(3));
        const named = yield* playback.namesUpTo(2);

        assert.deepStrictEqual(whileOpen, []);
        assert.deepStrictEqual(named.at(-1)?.how, "written");
        assert.deepStrictEqual(named.at(-1)?.name, "Waiting on a sleep");
      }),
  );

  it.effect(
    "the Host's stop ends the process, and the next start closes the open Background Task as cancelled",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const playback = replayRecording(recording);
        const run = yield* Scope.make();
        const client = yield* connect(yield* hostOn(dataFolder, playback).pipe(Scope.provide(run)));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));

        yield* Scope.close(run, Exit.void);
        const atTheStop = playback.queries();
        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(recording)));
        const whole = yield* wholeOf(back, sessionId);
        const row = yield* rowOf(back, sessionId);

        assert.deepStrictEqual(atTheStop, { started: 1, ended: 1 });
        const task = whole.items.find((item) => item.content._tag === "BackgroundTask");
        assert.strictEqual(task?.closing, "cancelled");
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.strictEqual(row?.state, "idle");
      }),
  );

  it.effect("deleting a Session with an open Background Task ends its stream", () =>
    Effect.gen(function* () {
      const playback = replayRecording(recording);
      const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
      const sessionId = yield* startSession(client);
      yield* send(client, sessionId, startsTheCommand);
      yield* playUntil(client, sessionId, turnsEnded(1));

      yield* client.DeleteSession({ sessionId });
      const opened = yield* Effect.flip(wholeOf(client, sessionId));

      assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
        started: 1,
        ended: 1,
      });
      assert.strictEqual(opened._tag, "SessionNotFound");
    }),
  );

  it.effect(
    "a change of the Permission Mode within the wait ends the process at once, so that the next Turn runs as the Session is set",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, endingBeforeTheSecondMessage);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (held) => turnsEnded(1)(held) && taskClosed(held));
        const before = playback.queries();

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });

        assert.deepStrictEqual(before, { started: 1, ended: 0 });
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
      }),
  );

  it.effect(
    "a stop of a Turn that Claude Code gives no result for in time ends the Turn and leaves the command running, whose end still starts Claude Code's own Turn",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, stoppedWithoutAResult);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, meanwhile);
        yield* playUntil(client, sessionId, (held) => held.turns.length === 2);
        yield* client.StopTurn({ sessionId });
        const stopped = yield* playUntil(client, sessionId, turnsEnded(2));
        const atTheStop = playback.queries();

        const held = yield* playUntil(client, sessionId, turnsEnded(3));

        assert.strictEqual(stopped.turns[1]?.end?.reason, "interrupted");
        assert.isNull(tasksIn(stopped)[0]?.closing);
        assert.deepStrictEqual(atTheStop, { started: 1, ended: 0 });
        assert.strictEqual(tasksIn(held)[0]?.closing, "completed");
        assert.strictEqual(held.turns[2]?.end?.reason, "completed");
        assert.isNotNull(held.turns[2]?.harnessStarted ?? null);
      }),
  );

  it.effect(
    "after the Host's stop cut a command, the next start closes it as cancelled, and the next message resumes Claude Code's conversation and is answered past the result Claude Code gives for the cut command",
    () =>
      Effect.gen(function* () {
        const cut = "background-command-cut";
        const [first = "", next = ""] = recordedMessages(cut);
        const dataFolder = yield* throwawayDataFolder;
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, replayRecording(cut, { waitsAtItsEnd: true })).pipe(
            Scope.provide(run),
          ),
        );
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, turnsEnded(1));
        const rowBeforeTheStop = yield* rowOf(client, sessionId);

        yield* Scope.close(run, Exit.void);
        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(cut)));
        yield* send(back, sessionId, next);
        const held = yield* playUntil(back, sessionId, turnsEnded(2));

        assert.strictEqual(rowBeforeTheStop?.state, "working");
        assert.strictEqual(tasksIn(held)[0]?.closing, "cancelled");
        assert.strictEqual(held.turns[1]?.end?.reason, "completed");
        assert.deepStrictEqual(held.turns[1]?.conversation, held.turns[0]?.conversation);
        assert.strictEqual(answerOf(held, held.turns[1]?.id), "next");
      }),
  );
});

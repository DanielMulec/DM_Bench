import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { Allow, BackgroundTask, modelOption, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionRow, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Queue,
  Redacted,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

import { AgentSdkFailed } from "./agent-sdk.ts";
import { claudeCodeAdapter, stopLimit } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";
import type { Playback, PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import { withoutTrust } from "./test-support/adapters.ts";
import { modeNoting } from "./test-support/mode-noting.ts";
import { settingsOf, signallingInterrupt, untilStill } from "./test-support/next-message.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const recording = "background-command-finished";
const [startsTheCommand = "", meanwhile = ""] = recordedMessages(recording);

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-background-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [withoutTrust(claudeCodeAdapter({ sdk }))] });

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

const startSession = (client: HostClient, played = recording) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(played);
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

/** At most a minute of the clock: 600 steps of 100 milliseconds. */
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

const withoutTheNoticeTurn: PlaybackOptions = {
  edit: (lines) => lines.slice(0, lines.findIndex((line) => isLiveSet(line, true)) + 1),
};

/**
 * Leaves out Claude Code's own Turn for the command's notice, as when the user's message
 * overtook it.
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
};

/** The recording up to the second Turn's start, then an interrupt Claude Code never answers. */
const silentAfterTheInterrupt: PlaybackOptions = {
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
    return [...lines.slice(0, begun + 1), interrupt];
  },
};

// The time Claude Code reported the command started, on the clock of a query started at 0.
const recordedTaskStart = readRecording(recording).flatMap((entry) =>
  "out" in entry && entry.out.type === "system" && entry.out.subtype === "task_started"
    ? [entry.t]
    : [],
)[0];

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
            startedAt: DateTime.makeUnsafe(present(recordedTaskStart)),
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
    "when the command ends, its Background Task closes as completed with Claude Code's line, the Turn Claude Code starts by itself is saved without a user message and names the task, and the process stays after its end",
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
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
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
    "after the command ended, the process stays once the clock passes the wait for Claude Code's own Turn and ends after the idle time, and meanwhile the row no longer says working",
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
        yield* client.DescribeHost();
        const afterTheWait = playback.queries();
        yield* TestClock.adjust("35 minutes");
        const afterTheIdleTime = yield* queriesOnceEnded(client, playback, 1);
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(rowInTheWait?.state, "idle");
        assert.deepStrictEqual(before, { started: 1, ended: 0 });
        assert.deepStrictEqual(afterTheWait, { started: 1, ended: 0 });
        assert.deepStrictEqual(afterTheIdleTime, { started: 1, ended: 1 });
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
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a change of the Model within the wait is saved and ends no process, also past the wait",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, endingBeforeTheSecondMessage);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (held) => turnsEnded(1)(held) && taskClosed(held));

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        const saved = (yield* settingsOf(client, sessionId)).settings;
        const atTheChange = playback.queries();
        yield* TestClock.adjust(Duration.seconds(11));
        yield* client.DescribeHost();

        assert.strictEqual(saved.picks[modelOption], "sonnet");
        assert.deepStrictEqual(atTheChange, { started: 1, ended: 0 });
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a rename while a Background Task holds the stream reaches the running query at once, and nothing is written into the conversation's file once the idle time has ended the stream",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        // The title made for the first message reached the query while the first Turn ran.
        yield* client.RenameSession({ sessionId, title: "Waiting on a sleep" });
        const named = yield* playback.namesUpTo(3);
        const taskOpenWhenNamed = tasksIn(yield* wholeOf(client, sessionId))[0]?.closing;
        yield* send(client, sessionId, meanwhile);
        yield* playUntil(client, sessionId, turnsEnded(3));
        yield* TestClock.adjust("35 minutes");
        const afterTheIdleTime = yield* queriesOnceEnded(client, playback, 1);

        assert.deepStrictEqual(
          named.map(({ how }) => how),
          ["startedWith", "handedToQuery", "handedToQuery"],
        );
        assert.strictEqual(named[2]?.name, "Waiting on a sleep");
        assert.isNull(taskOpenWhenNamed);
        assert.deepStrictEqual(afterTheIdleTime, { started: 1, ended: 1 });
        assert.deepStrictEqual(playback.names, named);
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
    "a change of Plan within the wait leaves the process, and the next message is handed in once Claude Code is set to its plan mode",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, {
          edit: (lines, place) => {
            const edited = endingBeforeTheSecondMessage.edit?.(lines, place) ?? lines;
            const second = edited.flatMap((line, at) => ("in" in line ? [at] : []))[1] ?? 0;
            const before = edited[second];
            const set: Played = {
              t: before !== undefined && "t" in before ? before.t : 0,
              call: { setPermissionMode: "plan" },
            };
            return [...edited.slice(0, second), set, ...edited.slice(second)];
          },
        });
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, (held) => turnsEnded(1)(held) && taskClosed(held));

        yield* client.ChangeSessionSettings({ sessionId, plan: true });
        assert.isTrue((yield* settingsOf(client, sessionId)).settings.plan);
        const afterTheChange = playback.queries();
        yield* send(client, sessionId, meanwhile);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.deepStrictEqual(afterTheChange, { started: 1, ended: 0 });
        assert.strictEqual(answerOf(held, held.turns[1]?.id), "meanwhile");
        assert.deepStrictEqual(held.turns[1]?.conversation, held.turns[0]?.conversation);
        assert.strictEqual(playback.queries().started, 1);
      }),
  );

  it.effect(
    "a stop of a Turn that Claude Code gives no result for in time ends the Turn as interrupted at the stop's limit, and the process with it: the command closes as interrupted, and no further Turn follows",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(recording, silentAfterTheInterrupt);
        const interrupted = yield* Deferred.make<void>();
        const client = yield* connect(
          yield* hostOn(yield* throwawayDataFolder, signallingInterrupt(playback, interrupted)),
        );
        const sessionId = yield* startSession(client);
        yield* send(client, sessionId, startsTheCommand);
        yield* playUntil(client, sessionId, turnsEnded(1));
        yield* send(client, sessionId, meanwhile);
        yield* playUntil(client, sessionId, (held) => held.turns.length === 2);
        yield* client.StopTurn({ sessionId });
        yield* Deferred.await(interrupted);
        yield* TestClock.adjust(Duration.subtract(stopLimit, Duration.millis(1)));
        const beforeTheLimit = yield* wholeOf(client, sessionId);
        yield* TestClock.adjust(Duration.millis(1));
        const held = yield* untilStill(
          client,
          sessionId,
          (now) => turnsEnded(2)(now) && taskClosed(now),
        );
        const row = yield* rowOf(client, sessionId);

        assert.isNull(beforeTheLimit.turns[1]?.end ?? null);
        assert.strictEqual(held.turns[1]?.end?.reason, "interrupted");
        assert.strictEqual(tasksIn(held)[0]?.closing, "interrupted");
        assert.strictEqual(held.turns.length, 2);
        assert.strictEqual(row?.state, "idle");
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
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
          yield* hostOn(dataFolder, replayRecording(cut)).pipe(Scope.provide(run)),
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

const stopped = "background-task-stopped";
const [startsTwoAndWrites = "", writesNotes = ""] = recordedMessages(stopped);

/** Claude Code's line at the end of each task of the recording, in the recording's order. */
const taskNotificationSummaries = (played: string) =>
  readRecording(played).flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "task_notification"
      ? [entry.out.summary]
      : [],
  );

const stoppedSummaries = taskNotificationSummaries(stopped);

// The recording of a Turn stopped while a subagent and a command it started run in the background,
// and a message after it.
const turnStopped = "background-turn-stopped";
const [startsBothAndCounts = "", afterTheStop = ""] = recordedMessages(turnStopped);

const turnStoppedSummaries = taskNotificationSummaries(turnStopped);

const requestsIn = (held: Held, turnId: string | undefined) =>
  held.items.filter((item) => item.turnId === turnId && item.content._tag === "HarnessRequest");

/** Plays the recording of the tasks the user stopped until its Turn asks, and allows that. */
const allowingTheWrite = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  const waitingIn = (held: Held) => (item: SessionItem) =>
    item.content._tag === "HarnessRequest" &&
    item.closing === null &&
    item.turnId === held.turns[turns - 1]?.id;
  const asking = yield* playUntil(client, sessionId, (held) => held.items.some(waitingIn(held)));
  const request = present(asking.items.find(waitingIn(asking)));
  yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Allow({}) });
  return yield* playUntil(client, sessionId, turnsEnded(turns));
});

/**
 * Plays the recording of the tasks the user stopped through its first Turn, which starts two
 * commands in the background and asks to write a file under "Ask for approval", allowed.
 */
const firstTurnOfTheStops = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  yield* send(client, sessionId, startsTwoAndWrites);
  return yield* allowingTheWrite(client, sessionId, 1);
});

/** Plays both Turns of the recording of the tasks the user stopped; the two commands run on. */
const turnsOfTheStops = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  yield* firstTurnOfTheStops(client, sessionId);
  yield* send(client, sessionId, writesNotes);
  return yield* allowingTheWrite(client, sessionId, 2);
});

/** Notes each message handed in as it is handed in, before the recording takes it. */
const refusingTheMode = (sdk: AgentSdk) => {
  const handedIn: Array<unknown> = [];
  const gate = Deferred.makeUnsafe<void>();
  const noted: AgentSdk = {
    ...sdk,
    query: (params) => {
      const taken: Array<SDKUserMessage> = [];
      const waiting: Array<() => void> = [];
      void (async () => {
        for await (const message of params.prompt) {
          handedIn.push(message.message.content);
          taken.push(message);
          waiting.shift()?.();
        }
      })();
      async function* prompt(): AsyncGenerator<SDKUserMessage> {
        for (;;) {
          const next = taken.shift();
          if (next === undefined) {
            await new Promise<void>((resume) => {
              waiting.push(resume);
            });
          } else {
            yield next;
          }
        }
      }
      return Effect.map(sdk.query({ ...params, prompt: prompt() }), (running) => ({
        ...running,
        setPermissionMode: () =>
          Effect.andThen(
            Deferred.await(gate),
            Effect.fail(new AgentSdkFailed({ message: "Claude Code refused the mode." })),
          ),
      }));
    },
  };
  return { sdk: noted, handedIn, refuse: Deferred.succeed(gate, undefined) };
};

const holdingTheFirstStop = (sdk: AgentSdk) => {
  const called: Array<string> = [];
  const gate = Deferred.makeUnsafe<void>();
  const noted: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        stopTask: (taskId: string) =>
          Effect.suspend(() => {
            called.push(taskId);
            return Effect.andThen(
              called.length === 1 ? Deferred.await(gate) : Effect.void,
              running.stopTask(taskId),
            );
          }),
      })),
  };
  return { sdk: noted, called, answer: Deferred.succeed(gate, undefined) };
};

describe("background tasks the user stops, in the Claude Code Harness Adapter", () => {
  it.effect(
    "Stop all hands Claude Code the stops one after another: the second once Claude Code answered the first",
    () =>
      Effect.gen(function* () {
        const holding = holdingTheFirstStop(replayRecording(stopped));
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, holding.sdk));
        const sessionId = yield* startSession(client, stopped);
        yield* turnsOfTheStops(client, sessionId);

        yield* client.StopAllBackgroundTasks({ sessionId });
        for (let asked = 0; asked < 100 && holding.called.length === 0; asked += 1) {
          yield* client.DescribeHost();
        }
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        const whileTheFirstWaits = [...holding.called];
        yield* holding.answer;
        const held = yield* playUntil(client, sessionId, (now) =>
          tasksIn(now).every((task) => task.closing !== null),
        );

        assert.strictEqual(whileTheFirstWaits.length, 1);
        assert.strictEqual(holding.called.length, 2);
        assert.deepStrictEqual(
          tasksIn(held).map((task) => [task.rawId, task.closing]),
          holding.called.map((taskId) => [taskId, "interrupted"]),
        );
      }),
  );

  it.effect(
    "Plan switched on while the tasks run, which Claude Code refuses to set for the next Turn, fails that Turn in Claude Code's words, and neither its message nor one sent into it meanwhile is handed in",
    () =>
      Effect.gen(function* () {
        const refusing = refusingTheMode(replayRecording(stopped));
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, refusing.sdk));
        const sessionId = yield* startSession(client, stopped);
        yield* firstTurnOfTheStops(client, sessionId);
        yield* client.ChangeSessionSettings({ sessionId, plan: true });
        assert.isTrue((yield* settingsOf(client, sessionId)).settings.plan);
        yield* send(client, sessionId, writesNotes);
        yield* playUntil(client, sessionId, (held) => held.turns.length === 2);
        const sentInto = yield* send(client, sessionId, "And then reply with another word.");

        yield* refusing.refuse;
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.strictEqual(held.turns[1]?.end?.reason, "failed");
        assert.strictEqual(held.turns[1]?.end?.message, "Claude Code refused the mode.");
        assert.strictEqual(
          held.items.find((item) => item.id === sentInto)?.turnId,
          held.turns[1]?.id,
        );
        assert.deepStrictEqual(refusing.handedIn, [startsTwoAndWrites]);
        assert.deepStrictEqual(
          tasksIn(held).map((task) => task.closing),
          [null, null],
        );
      }),
  );

  it.effect(
    'a process under "Ask for approval" is started without the option that permits bypassing and asks for a permission; a change to Full access while the tasks run and no Turn does is saved, and the next message is refused with its reason, is not saved, and no query is started or ended',
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(stopped);
        const noting = modeNoting(playback);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, noting.sdk));
        const sessionId = yield* startSession(client, stopped);
        const first = yield* firstTurnOfTheStops(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        const saved = (yield* settingsOf(client, sessionId)).settings;
        const itemId = SessionItemId.make(randomUUID());
        const refused = yield* Effect.flip(
          client.SendMessage({ sessionId, itemId, text: writesNotes }),
        );
        const held = yield* wholeOf(client, sessionId);

        assert.strictEqual(saved.permissionMode, "fullAccess");
        assert.deepStrictEqual(noting.started, [
          { permissionMode: "default", bypass: undefined, sparesTasks: undefined },
        ]);
        assert.strictEqual(requestsIn(first, first.turns[0]?.id).length, 1);
        assert.strictEqual(
          refused._tag === "SendRefused" && refused.reason,
          "backgroundTasksRunning",
        );
        assert.isUndefined(held.items.find((item) => item.id === itemId));
        assert.strictEqual(held.turns.length, 1);
        assert.deepStrictEqual(
          tasksIn(held).map((task) => task.closing),
          [null, null],
        );
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a Turn stopped while a subagent and a command run in the background ends as interrupted, and the stream with it: Claude Code's interrupt stops the subagent, the Turn's end closes the command as interrupted, and the stream's end ends the process, and the Session's row no longer says working",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(turnStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, turnStopped);
        yield* send(client, sessionId, startsBothAndCounts);
        const running = yield* playUntil(client, sessionId, (held) => tasksIn(held).length === 2);
        const rowWhileItRuns = yield* rowOf(client, sessionId);

        yield* client.StopTurn({ sessionId });
        const held = yield* playUntil(
          client,
          sessionId,
          (now) => turnsEnded(1)(now) && tasksIn(now).every((task) => task.closing !== null),
        );
        const row = yield* rowOf(client, sessionId);

        const [subagent, command] = tasksIn(held);
        assert.deepStrictEqual(
          tasksIn(running).map((task) => task.closing),
          [null, null],
        );
        assert.strictEqual(rowWhileItRuns?.state, "working");
        assert.strictEqual(held.turns[0]?.end?.reason, "interrupted");
        assert.deepStrictEqual(
          [subagent, command].map((task) =>
            task?.content._tag === "BackgroundTask" ? [task.content.kind, task.closing] : [],
          ),
          [
            ["subagent", "interrupted"],
            ["command", "interrupted"],
          ],
        );
        assert.strictEqual(
          subagent?.content._tag === "BackgroundTask" && subagent.content.endLine,
          turnStoppedSummaries[0],
        );
        assert.isNull(command?.content._tag === "BackgroundTask" ? command.content.endLine : "");
        assert.strictEqual(row?.state, "idle");
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
      }),
  );

  it.effect(
    "the message after such a stop is answered on a new query that resumes the conversation, past Claude Code's results for the tasks that were cut",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(turnStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, turnStopped);
        yield* send(client, sessionId, startsBothAndCounts);
        yield* playUntil(client, sessionId, (held) => tasksIn(held).length === 2);
        yield* client.StopTurn({ sessionId });
        yield* playUntil(
          client,
          sessionId,
          (now) => turnsEnded(1)(now) && tasksIn(now).every((task) => task.closing !== null),
        );

        const itemId = yield* send(client, sessionId, afterTheStop);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        const [first, second] = held.turns;
        assert.strictEqual(second?.end?.reason, "completed");
        assert.strictEqual(second?.conversation.conversationId, first?.conversation.conversationId);
        assert.isNotNull(second?.conversation.conversationId ?? null);
        assert.deepStrictEqual(
          userMessagesOf(held, second?.id).map((item) => [item.id, item.closing]),
          [[itemId, "completed"]],
        );
        assert.strictEqual(answerOf(held, second?.id), "next");
        assert.isNull(second?.harnessStarted ?? null);
        assert.deepStrictEqual(
          tasksIn(held).map((task) => [task.turnId === first?.id, task.closing]),
          [
            [true, "interrupted"],
            [true, "interrupted"],
          ],
        );
        assert.deepStrictEqual(playback.queries(), { started: 2, ended: 1 });
      }),
  );

  it.effect(
    "one task stopped closes as interrupted with Claude Code's line, and the other keeps running",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(stopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, stopped);
        const [one, other] = tasksIn(yield* turnsOfTheStops(client, sessionId));

        yield* client.StopBackgroundTask({ sessionId, itemId: present(one).id });
        const held = yield* playUntil(client, sessionId, taskClosed);
        const row = yield* rowOf(client, sessionId);

        const [stoppedOne, runningOne] = tasksIn(held);
        assert.strictEqual(stoppedOne?.id, one?.id);
        assert.strictEqual(stoppedOne?.closing, "interrupted");
        assert.strictEqual(
          stoppedOne?.content._tag === "BackgroundTask" && stoppedOne.content.endLine,
          stoppedSummaries[0],
        );
        assert.strictEqual(runningOne?.id, other?.id);
        assert.isNull(runningOne?.closing);
        assert.strictEqual(row?.state, "working");
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "Stop all closes every open task as interrupted, and the process stays past the notice wait and ends at the idle time",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(stopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, stopped);
        yield* turnsOfTheStops(client, sessionId);

        yield* client.StopAllBackgroundTasks({ sessionId });
        const held = yield* playUntil(client, sessionId, (now) =>
          tasksIn(now).every((task) => task.closing !== null),
        );
        yield* TestClock.adjust(Duration.seconds(11));
        yield* client.DescribeHost();
        const afterTheWait = playback.queries();
        const row = yield* rowOf(client, sessionId);
        yield* TestClock.adjust("35 minutes");
        const after = yield* queriesOnceEnded(client, playback, 1);

        assert.deepStrictEqual(
          tasksIn(held).map((task) => [
            task.closing,
            task.content._tag === "BackgroundTask" && task.content.endLine,
          ]),
          stoppedSummaries.map((summary) => ["interrupted", summary]),
        );
        assert.deepStrictEqual(afterTheWait, { started: 1, ended: 0 });
        assert.deepStrictEqual(after, { started: 1, ended: 1 });
        assert.strictEqual(row?.state, "idle");
      }),
  );

  it.effect(
    "a change of the Model while a task is open is saved and ends no process, before or after the last task ended",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(stopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, stopped);
        yield* turnsOfTheStops(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, picks: { [modelOption]: "sonnet" } });
        const saved = (yield* settingsOf(client, sessionId)).settings;
        const whileOpen = playback.queries();
        yield* client.StopAllBackgroundTasks({ sessionId });
        yield* playUntil(client, sessionId, (now) =>
          tasksIn(now).every((task) => task.closing !== null),
        );
        yield* TestClock.adjust(Duration.seconds(11));
        yield* client.DescribeHost();

        assert.strictEqual(saved.picks[modelOption], "sonnet");
        assert.deepStrictEqual(whileOpen, { started: 1, ended: 0 });
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );
});

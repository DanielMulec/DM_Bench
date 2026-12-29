import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { Allow, SessionItemId } from "@dm-bench/core/shapes";
import type {
  BackgroundTask,
  SessionId,
  SessionItem,
  SessionRow,
  SessionUpdate,
} from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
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
import { signallingInterrupt, untilStill } from "./test-support/next-message.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const asking = "background-subagent-request";
const askingStopped = "background-subagent-request-stopped";
const watchAndCommands = "background-watch-and-commands";
const workflowRun = "background-workflow-run";
const eachKindStopped = "background-tasks-of-each-kind-stopped";

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-background-subagents-test-" });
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

const startSession = (client: HostClient, played: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(played);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

const sendTheFirst = (client: HostClient, sessionId: SessionId, played: string) =>
  client.SendMessage({
    sessionId,
    itemId: SessionItemId.make(randomUUID()),
    text: recordedMessages(played)[0] ?? "",
  });

interface Held {
  readonly items: ReadonlyArray<SessionItem>;
  readonly turns: ReadonlyArray<NonNullable<SessionUpdate["turns"]>[number]>;
}

const heldOf = (updates: ReadonlyArray<SessionUpdate>): Held => ({
  items: [...new Map(updates.flatMap((u) => u.items).map((item) => [item.id, item])).values()],
  turns: [...new Map(updates.flatMap((u) => u.turns).map((turn) => [turn.id, turn])).values()],
});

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
  return { ...heldOf(received), received };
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

const taskOf = (item: SessionItem): BackgroundTask =>
  item.content._tag === "BackgroundTask" ? item.content : assert.fail("No Background Task.");

const turnsEnded = (count: number) => (held: Held) =>
  held.turns.length >= count && held.turns.slice(0, count).every((turn) => turn.end !== null);

const requestsIn = (held: Held) =>
  held.items.filter((item) => item.content._tag === "HarnessRequest");

const openRequest = (held: Held) => requestsIn(held).find((item) => item.closing === null);

const subagentsOwn = (held: Held, task: SessionItem) =>
  held.items.filter((item) => item.subagent?.id === taskOf(task).toolCall);

const toolOf = (item: SessionItem | undefined) =>
  item?.content._tag === "ToolCall" ? item.content.tool : undefined;

describe("a subagent in the background in the Claude Code Harness Adapter", () => {
  it.effect(
    "outlives its Turn: its Background Task and its own rows are saved in the Turn that started it as they arrive after that Turn's end, named by the tool call that started it",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(asking);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, asking);
        yield* sendTheFirst(client, sessionId, asking);
        const atItsEnd = yield* playUntil(client, sessionId, turnsEnded(1));
        const held = yield* playUntil(client, sessionId, (now) => openRequest(now) !== undefined);
        const row = yield* rowOf(client, sessionId);

        const [turn] = held.turns;
        const task = present(tasksIn(held)[0]);
        const agentCall = held.items.find((item) => item.id === taskOf(task).toolCall);
        assert.strictEqual(toolOf(agentCall), "Agent");
        assert.strictEqual(taskOf(task).kind, "subagent");
        assert.strictEqual(taskOf(task).title, "Sleep then write a.txt");
        assert.include(taskOf(task).asked, "sleep 6");
        assert.strictEqual(task.turnId, turn?.id);
        assert.isNull(task.closing);
        assert.deepStrictEqual(subagentsOwn(atItsEnd, task), []);
        const own = subagentsOwn(held, task);
        assert.deepStrictEqual(own.filter((item) => item.content._tag === "ToolCall").map(toolOf), [
          "Bash",
          "Write",
        ]);
        assert.isTrue(own.every((item) => item.turnId === turn?.id));
        assert.isTrue(own.every((item) => item.subagent?.parent === null));
        assert.strictEqual(held.turns.length, 1);
        assert.strictEqual(turn?.end?.reason, "completed");
        assert.strictEqual(row?.state, "waitingForUser");
      }),
  );

  it.effect(
    "a Harness Request it opens while no Turn runs is saved in the starting Turn, answered then, and the Turn Claude Code starts for its end names it; the process stays after the wait",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(asking);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, asking);
        yield* sendTheFirst(client, sessionId, asking);
        const waiting = yield* playUntil(
          client,
          sessionId,
          (now) => openRequest(now) !== undefined,
        );
        const request = present(openRequest(waiting));
        yield* client.AnswerRequest({ sessionId, itemId: request.id, answer: new Allow({}) });
        const held = yield* playUntil(client, sessionId, turnsEnded(2));
        const row = yield* rowOf(client, sessionId);

        const [first, second] = held.turns;
        const task = present(tasksIn(held)[0]);
        assert.strictEqual(request.turnId, first?.id);
        assert.strictEqual(request.subagent?.id, taskOf(task).toolCall);
        assert.isTrue(waiting.turns.every((turn) => turn.end !== null));
        assert.strictEqual(
          requestsIn(held).find((item) => item.id === request.id)?.closing,
          "completed",
        );
        const write = subagentsOwn(held, task).find((item) => toolOf(item) === "Write");
        assert.strictEqual(write?.closing, "completed");
        assert.strictEqual(task.closing, "completed");
        assert.strictEqual(taskOf(task).endLine, "written");
        assert.isNotNull(taskOf(task).ranForMillis);
        assert.deepStrictEqual(second?.harnessStarted?.task, task.id);
        assert.strictEqual(second?.end?.reason, "completed");
        assert.strictEqual(row?.state, "idle");
        yield* TestClock.adjust("11 seconds");
        yield* client.DescribeHost();
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "Stop on the request its subagent opens while no Turn runs stops that task alone: the request and the task close as interrupted, Claude Code's own Turn for it follows, and the process stays",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(askingStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, askingStopped);
        yield* sendTheFirst(client, sessionId, askingStopped);
        const asked = yield* playUntil(client, sessionId, (now) => openRequest(now) !== undefined);
        const mainAgents = present(openRequest(asked));
        yield* client.AnswerRequest({ sessionId, itemId: mainAgents.id, answer: new Allow({}) });
        const subagentAsked = yield* playUntil(
          client,
          sessionId,
          (now) => turnsEnded(1)(now) && openRequest(now) !== undefined,
        );
        const subagents = present(openRequest(subagentAsked));
        const task = present(tasksIn(subagentAsked)[0]);
        yield* client.StopBackgroundTask({ sessionId, itemId: task.id });
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        assert.isNull(mainAgents.subagent);
        assert.strictEqual(subagentAsked.turns[0]?.end?.reason, "completed");
        assert.strictEqual(subagents.subagent?.id, taskOf(task).toolCall);
        assert.strictEqual(subagents.turnId, subagentAsked.turns[0]?.id);
        assert.strictEqual(subagentAsked.turns.length, 1);
        const closings = new Map(requestsIn(held).map((item) => [item.id, item.closing]));
        assert.strictEqual(closings.get(mainAgents.id), "completed");
        assert.strictEqual(closings.get(subagents.id), "interrupted");
        assert.strictEqual(present(tasksIn(held)[0]).closing, "interrupted");
        assert.deepStrictEqual(held.turns[1]?.harnessStarted?.task, task.id);
        assert.strictEqual(held.turns[1]?.end?.reason, "completed");
        assert.deepStrictEqual(playback.queries(), { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "after the Host's stop, the next start closes the open subagent and its work still open as cancelled",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const playback = replayRecording(asking);
        const run = yield* Scope.make();
        const client = yield* connect(yield* hostOn(dataFolder, playback).pipe(Scope.provide(run)));
        const sessionId = yield* startSession(client, asking);
        yield* sendTheFirst(client, sessionId, asking);
        const running = yield* playUntil(client, sessionId, (now) =>
          now.items.some((item) => toolOf(item) === "Bash" && item.closing === null),
        );

        yield* Scope.close(run, Exit.void);
        const atTheStop = playback.queries();
        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(asking)));
        const whole = yield* wholeOf(back, sessionId);
        const row = yield* rowOf(back, sessionId);

        const bash = present(running.items.find((item) => toolOf(item) === "Bash"));
        const closings = new Map(whole.items.map((item) => [item.id, item.closing]));
        assert.deepStrictEqual(atTheStop, { started: 1, ended: 1 });
        assert.strictEqual(closings.get(present(tasksIn(running)[0]).id), "cancelled");
        assert.strictEqual(closings.get(bash.id), "cancelled");
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.strictEqual(row?.state, "idle");
      }),
  );
});

const isOut = (line: Played, subtype: string, taskId?: string) =>
  "out" in line &&
  line.out.type === "system" &&
  line.out.subtype === subtype &&
  (taskId === undefined || ("task_id" in line.out && line.out.task_id === taskId));

const recordedTaskIds = (played: string) =>
  readRecording(played).flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "task_started"
      ? [entry.out.task_id]
      : [],
  );

/**
 * The recording with the second command's end, and the empty set of live tasks after it, at the
 * very time of the first command's end, right after it and before Claude Code's own Turn for it.
 */
const bothCommandsEndingAtOnce: PlaybackOptions = {
  edit: (lines) => {
    const [first = "", second = ""] = recordedTaskIds(watchAndCommands);
    const firstEnds = present(lines.find((line) => isOut(line, "task_notification", first)));
    const liveSets = lines.filter((line) => isOut(line, "background_tasks_changed"));
    const onlySecondLive = liveSets.at(-2);
    const noneLive = liveSets.at(-1);
    const ofSecond = (line: Played) =>
      line === noneLive ||
      ["task_updated", "task_notification"].some((subtype) => isOut(line, subtype, second));
    const moved = lines
      .filter(ofSecond)
      .map((line) => ({ ...line, t: "t" in firstEnds ? firstEnds.t : 0 }));
    const rest = lines.filter((line) => !ofSecond(line) && line !== onlySecondLive);
    const place = rest.indexOf(firstEnds) + 1;
    return [...rest.slice(0, place), ...moved, ...rest.slice(place)];
  },
};

/**
 * The recording with the watch marked by Claude Code as no activity of its own (`ambient`), in
 * the set of live tasks alone or also where it started.
 */
const withTheWatchAmbient = (where: "inTheLiveSet" | "alsoAtItsStart"): PlaybackOptions => ({
  edit: (lines) => {
    const [, , watch = ""] = recordedTaskIds(watchAndCommands);
    return lines.map((line): Played => {
      if (!("out" in line) || line.out.type !== "system") {
        return line;
      }
      if (
        where === "alsoAtItsStart" &&
        line.out.subtype === "task_started" &&
        line.out.task_id === watch
      ) {
        return { ...line, out: { ...line.out, ambient: true } };
      }
      if (line.out.subtype === "background_tasks_changed") {
        const tasks = line.out.tasks.map((task) =>
          task.task_id === watch ? { ...task, ambient: true } : task,
        );
        return { ...line, out: { ...line.out, tasks } };
      }
      return line;
    });
  },
});

/**
 * The recording up to the empty set of live tasks inside Claude Code's Turn for the first
 * command, which then never ends: the Agent SDK delivers nothing more and does not answer an
 * interrupt.
 */
const silentAfterTheLastTaskLeft = (sdk: Playback): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({ ...running, interrupt: Effect.void })),
});

const upToTheLastTaskLeaving: PlaybackOptions = {
  edit: (lines) =>
    lines.slice(0, lines.findLastIndex((line) => isOut(line, "background_tasks_changed")) + 1),
};

describe("a watch, a workflow run and commands in the background in the Claude Code Harness Adapter", () => {
  it.effect(
    "when the last task left while Claude Code's own Turn ran, a stop of that Turn that ends at the stop's limit ends the process with it",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(watchAndCommands, upToTheLastTaskLeaving);
        const interrupted = yield* Deferred.make<void>();
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayDataFolder,
            signallingInterrupt(silentAfterTheLastTaskLeft(playback), interrupted),
          ),
        );
        const sessionId = yield* startSession(client, watchAndCommands);
        yield* sendTheFirst(client, sessionId, watchAndCommands);
        const running = yield* playUntil(
          client,
          sessionId,
          (now) => now.turns.length === 3 && tasksIn(now).every((task) => task.closing !== null),
        );
        yield* client.StopTurn({ sessionId });
        yield* Deferred.await(interrupted);
        yield* TestClock.adjust(Duration.subtract(stopLimit, Duration.millis(1)));
        const beforeTheLimit = yield* wholeOf(client, sessionId);
        yield* TestClock.adjust(Duration.millis(1));
        const stopped = yield* untilStill(client, sessionId, turnsEnded(3));
        const queries = yield* queriesOnceEnded(client, playback, 1);

        assert.isNull(running.turns[2]?.end ?? null);
        assert.isNull(beforeTheLimit.turns[2]?.end ?? null);
        assert.strictEqual(stopped.turns[2]?.end?.reason, "interrupted");
        assert.deepStrictEqual(queries, { started: 1, ended: 1 });
      }),
  );

  it.effect.each(["inTheLiveSet", "alsoAtItsStart"] as const)(
    "a task Claude Code marks as no activity of its own (%s) is not reported, and its tool call stays a tool call",
    (where) =>
      Effect.gen(function* () {
        const playback = replayRecording(watchAndCommands, withTheWatchAmbient(where));
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, watchAndCommands);
        yield* sendTheFirst(client, sessionId, watchAndCommands);
        const held = yield* playUntil(client, sessionId, turnsEnded(4));

        assert.deepStrictEqual(
          tasksIn(held).map((task) => taskOf(task).kind),
          ["command", "command"],
        );
        assert.strictEqual(
          held.items.find((item) => toolOf(item) === "Monitor")?.closing,
          "completed",
        );
      }),
  );

  it.effect(
    "a watch is reported as a watch and a command as a command, by the tool call that started each, and the Turn after the watch's end names it",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(watchAndCommands);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, watchAndCommands);
        yield* sendTheFirst(client, sessionId, watchAndCommands);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        const tasks = tasksIn(held);
        assert.deepStrictEqual(
          tasks.map((task) => [
            taskOf(task).kind,
            toolOf(held.items.find((item) => item.id === taskOf(task).toolCall)),
          ]),
          [
            ["command", "Bash"],
            ["command", "Bash"],
            ["watch", "Monitor"],
          ],
        );
        const watch = present(tasks[2]);
        assert.strictEqual(taskOf(watch).title, "ticks");
        assert.strictEqual(taskOf(watch).asked, "sleep 1; echo tick");
        assert.strictEqual(watch.closing, "completed");
        assert.deepStrictEqual(held.turns[1]?.harnessStarted?.task, watch.id);
      }),
  );

  it.effect(
    "two commands that end in the same moment each close as completed, and each Turn Claude Code starts after them is saved once, naming the command its result names; the process stays after the wait",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(watchAndCommands, bothCommandsEndingAtOnce);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, watchAndCommands);
        yield* sendTheFirst(client, sessionId, watchAndCommands);
        const held = yield* playUntil(client, sessionId, turnsEnded(4));
        yield* TestClock.adjust("11 seconds");
        yield* client.DescribeHost();
        const queries = playback.queries();
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(
          tasksIn(held).map((task) => task.closing),
          ["completed", "completed", "completed"],
        );
        assert.strictEqual(whole.turns.length, 4);
        assert.strictEqual(new Set(whole.turns.map((turn) => turn.id)).size, 4);
        assert.isTrue(whole.turns.every((turn) => turn.end?.reason === "completed"));
        const [firstCommand, secondCommand] = tasksIn(held);
        assert.deepStrictEqual(
          whole.turns.slice(2).map((turn) => turn.harnessStarted?.task ?? null),
          [present(firstCommand).id, present(secondCommand).id],
        );
        assert.deepStrictEqual(queries, { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a workflow run is reported as a workflow run with its title and Claude Code's line at its end, and the Turn after it names it",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(workflowRun);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, workflowRun);
        yield* sendTheFirst(client, sessionId, workflowRun);
        const held = yield* playUntil(client, sessionId, turnsEnded(2));

        const run = present(tasksIn(held)[0]);
        assert.strictEqual(taskOf(run).kind, "workflowRun");
        assert.strictEqual(taskOf(run).title, "One small agent");
        assert.strictEqual(
          toolOf(held.items.find((item) => item.id === taskOf(run).toolCall)),
          "Workflow",
        );
        assert.strictEqual(run.closing, "completed");
        assert.strictEqual(taskOf(run).endLine, 'Dynamic workflow "One small agent" completed');
        assert.deepStrictEqual(held.turns[1]?.harnessStarted?.task, run.id);
      }),
  );

  it.effect(
    "a subagent, a watch and a workflow run each stop with their own stop, one after another, and the process stays after the wait once the last has stopped",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(eachKindStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, eachKindStopped);
        yield* sendTheFirst(client, sessionId, eachKindStopped);
        const started = yield* playUntil(client, sessionId, turnsEnded(1));
        const kinds = tasksIn(started).map((task) => [taskOf(task).kind, task.closing]);
        const stoppedEach = [];
        for (const task of tasksIn(started)) {
          yield* client.StopBackgroundTask({ sessionId, itemId: task.id });
          const held = yield* playUntil(
            client,
            sessionId,
            (now) =>
              now.items.some((item) => item.id === task.id && item.closing !== null) &&
              now.turns.every((turn) => turn.end !== null),
          );
          stoppedEach.push(tasksIn(held).map((item) => item.closing));
        }
        yield* TestClock.adjust("11 seconds");
        yield* client.DescribeHost();
        const queries = playback.queries();
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(kinds, [
          ["subagent", null],
          ["watch", null],
          ["workflowRun", null],
        ]);
        assert.deepStrictEqual(stoppedEach, [
          ["interrupted", null, null],
          ["interrupted", "interrupted", null],
          ["interrupted", "interrupted", "interrupted"],
        ]);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.harnessStarted?.task ?? null),
          [null, present(tasksIn(started)[0]).id],
        );
        assert.deepStrictEqual(queries, { started: 1, ended: 0 });
      }),
  );

  it.effect(
    "a Turn stopped while a subagent, a watch and a workflow run it started are open ends each as interrupted with the stream, and the Session's row no longer says working",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(eachKindStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, eachKindStopped);
        yield* sendTheFirst(client, sessionId, eachKindStopped);
        const running = yield* playUntil(client, sessionId, (now) => tasksIn(now).length === 3);

        yield* client.StopTurn({ sessionId });
        const held = yield* playUntil(
          client,
          sessionId,
          (now) => turnsEnded(1)(now) && tasksIn(now).every((task) => task.closing !== null),
        );
        const row = yield* rowOf(client, sessionId);

        assert.isNull(running.turns[0]?.end ?? null);
        assert.strictEqual(held.turns[0]?.end?.reason, "interrupted");
        assert.deepStrictEqual(
          tasksIn(held).map((task) => [taskOf(task).kind, task.closing]),
          [
            ["subagent", "interrupted"],
            ["watch", "interrupted"],
            ["workflowRun", "interrupted"],
          ],
        );
        assert.strictEqual(row?.state, "idle");
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
      }),
  );

  it.effect(
    "a Turn Claude Code started by itself, stopped while a watch and a workflow run are still open, ends them as interrupted with the stream",
    () =>
      Effect.gen(function* () {
        const playback = replayRecording(eachKindStopped);
        const client = yield* connect(yield* hostOn(yield* throwawayDataFolder, playback));
        const sessionId = yield* startSession(client, eachKindStopped);
        yield* sendTheFirst(client, sessionId, eachKindStopped);
        const started = yield* playUntil(client, sessionId, turnsEnded(1));
        const subagent = present(tasksIn(started)[0]);
        yield* client.StopBackgroundTask({ sessionId, itemId: subagent.id });
        const ownTurn = yield* playUntil(client, sessionId, (now) => now.turns.length === 2);

        yield* client.StopTurn({ sessionId });
        const held = yield* playUntil(
          client,
          sessionId,
          (now) => turnsEnded(2)(now) && tasksIn(now).every((task) => task.closing !== null),
        );

        assert.deepStrictEqual(ownTurn.turns[1]?.harnessStarted?.task, subagent.id);
        assert.deepStrictEqual(
          tasksIn(ownTurn).map((task) => task.closing),
          ["interrupted", null, null],
        );
        assert.strictEqual(held.turns[1]?.end?.reason, "interrupted");
        assert.deepStrictEqual(
          tasksIn(held).map((task) => [taskOf(task).kind, task.closing]),
          [
            ["subagent", "interrupted"],
            ["watch", "interrupted"],
            ["workflowRun", "interrupted"],
          ],
        );
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "idle");
        assert.deepStrictEqual(yield* queriesOnceEnded(client, playback, 1), {
          started: 1,
          ended: 1,
        });
      }),
  );
});

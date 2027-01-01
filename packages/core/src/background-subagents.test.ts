import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import {
  Allow,
  AnswerText,
  BackgroundTask,
  HarnessRequest,
  Permission,
  SessionItemId,
  ToolCall,
} from "./shapes.ts";
import type { ItemClosing, SessionId, WholeSession } from "./shapes.ts";
import { untilWhole } from "./test-support/waits.ts";
import { ended, taken } from "./test-support/warm-streams.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";

const startsASubagent = "Start a subagent in the background.";
const keepsGoing = "Keep going until I stop you.";

const agentCall = SessionItemId.make("the-agent-call");
const task = SessionItemId.make("the-subagent-task");
const subagentsCall = SessionItemId.make("the-subagents-write");
const subagentsRequest = SessionItemId.make("the-subagents-request");
const ofTheSubagent = { id: agentCall, parent: null };
const subagentsCommand = SessionItemId.make("the-subagents-command");
const subagentsWatch = SessionItemId.make("the-subagents-watch");

const item = (
  id: SessionItemId,
  content: Extract<HarnessReport, { _tag: "ItemReported" }>["content"],
  closing: ItemClosing | null,
  subagent: typeof ofTheSubagent | null = null,
): HarnessReport => ({ _tag: "ItemReported", id, rawId: null, subagent, content, closing });

const subagentTask = (closing: ItemClosing | null) =>
  item(
    task,
    new BackgroundTask({
      kind: "subagent",
      title: "Write a file",
      asked: "Write a.txt",
      toolCall: agentCall,
      activity: null,
      endLine: closing === null ? null : "written",
      ranForMillis: null,
      startedAt: null,
    }),
    closing,
  );

const write = (closing: ItemClosing | null) =>
  item(
    subagentsCall,
    new ToolCall({ tool: "Write", asked: "a.txt", result: null, refused: false }),
    closing,
    ofTheSubagent,
  );

const request = (answered: boolean) =>
  item(
    subagentsRequest,
    new HarnessRequest({
      request: new Permission({
        tool: "Write",
        asked: "a.txt",
        toolCall: subagentsCall,
        sentence: null,
        reason: null,
        blockedPath: null,
        offersAllowForSession: true,
        answer: answered ? new Allow({}) : null,
      }),
    }),
    answered ? "completed" : null,
    ofTheSubagent,
  );

const taskOfTheSubagent = (
  id: SessionItemId,
  kind: "command" | "watch",
  closing: ItemClosing | null,
) =>
  item(
    id,
    new BackgroundTask({
      kind,
      title: "Left running",
      asked: "sleep 300",
      toolCall: SessionItemId.make(`the-call-of-${id}`),
      activity: null,
      endLine: null,
      ranForMillis: null,
      startedAt: null,
    }),
    closing,
    ofTheSubagent,
  );

type Control =
  | "leavesTwoRunning"
  | "watchEnds"
  | "works"
  | "asks"
  | "ends"
  | "wakes"
  | "holdsTheStop"
  | "stopEnds";

const harnessWithASubagent = Effect.fnUntraced(function* () {
  const noted: Array<string> = [];
  const control = yield* Queue.unbounded<Control>();
  let stopHeld = false;
  const onControl = (happened: Control): ReadonlyArray<HarnessReport> => {
    switch (happened) {
      case "leavesTwoRunning":
        return [
          taskOfTheSubagent(subagentsCommand, "command", null),
          taskOfTheSubagent(subagentsWatch, "watch", null),
        ];
      case "watchEnds":
        return [taskOfTheSubagent(subagentsWatch, "watch", "completed")];
      case "works":
        return [write(null)];
      case "asks":
        return [request(false)];
      case "ends":
        return [subagentTask("completed")];
      case "wakes":
        return [subagentTask(null)];
      case "holdsTheStop":
        stopHeld = true;
        return [];
      case "stopEnds":
        return [ended("interrupted")];
    }
  };
  const onInput = (input: StreamInput): ReadonlyArray<HarnessReport> => {
    noted.push(input._tag);
    switch (input._tag) {
      case "StartTurn":
        return [
          taken(input.message.id),
          item(SessionItemId.make(randomUUID()), new AnswerText({ text: "On it." }), "completed"),
        ];
      case "StopTurn":
        return stopHeld ? [] : [ended("interrupted")];
      case "AnswerRequest":
        return [request(true), write("completed")];
      case "StopTask":
        return input.task === subagentsCommand
          ? [taskOfTheSubagent(subagentsCommand, "command", "interrupted")]
          : [subagentTask("interrupted"), { _tag: "StreamHeld", held: false }];
      default:
        return [];
    }
  };
  const reportsOf = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.fromIterable([
      taken(start.message.id),
      item(
        agentCall,
        new ToolCall({ tool: "Agent", asked: "", result: "", refused: false }),
        "completed",
      ),
      subagentTask(null),
      { _tag: "StreamHeld", held: true } satisfies HarnessReport,
      ended("completed"),
    ]).pipe(
      Stream.concat(
        inputs.pipe(
          Stream.map(onInput),
          Stream.merge(Stream.fromQueue(control).pipe(Stream.map(onControl))),
          Stream.flatMap((reports) => Stream.fromIterable(reports)),
        ),
      ),
    );
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => ({
    reports: reportsOf(start, inputs),
    takesTurn: () => Effect.succeed(true),
  });
  return {
    noted,
    control,
    module: {
      id: "subagents",
      harnessAdapter: () => ({
        name: "A Harness with subagents in the background",
        capabilities: ["messageWhileTurnRuns", "backgroundTasks"] as const,
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: true,
        askDeclarations: () => Effect.succeed(null),
        runTurn,
      }),
    },
  };
});

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-background-subagents-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostWith = (harness: Effect.Success<ReturnType<typeof harnessWithASubagent>>) =>
  Effect.flatMap(throwawayFolder, (dataFolder) =>
    startHost({ dataFolder, port: 0, access, modules: [harness.module] }),
  );

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const itemOf = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((saved) => saved.id === id);

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

const withASecondTurnRunning = Effect.fnUntraced(function* (
  harness: Effect.Success<ReturnType<typeof harnessWithASubagent>>,
) {
  const client = yield* connect(yield* hostWith(harness));
  const project = yield* client.ProjectForFolder({ folder });
  const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
  yield* send(client, sessionId, startsASubagent);
  yield* untilWhole(client, sessionId, (whole) => whole.turns[0]?.end !== null);
  yield* send(client, sessionId, keepsGoing);
  const running = yield* untilWhole(client, sessionId, (whole) => whole.turns.length === 2);
  return { client, sessionId, first: running.turns[0]?.id, second: running.turns[1]?.id };
});

describe("a subagent in the background behind the Host's connection", () => {
  it.effect(
    "what it reports while a later Turn runs, its request among it, is saved in the Turn that started it, and the request takes its answer then",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, first, second, sessionId } = yield* withASecondTurnRunning(harness);
        yield* Queue.offer(harness.control, "works");
        yield* Queue.offer(harness.control, "asks");
        const asked = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsRequest) !== undefined,
        );
        yield* client.AnswerRequest({
          sessionId,
          itemId: subagentsRequest,
          answer: new Allow({}),
        });
        const whole = yield* untilWhole(
          client,
          sessionId,
          (now) => itemOf(now, subagentsCall)?.closing === "completed",
        );

        assert.strictEqual(itemOf(asked, subagentsCall)?.turnId, first);
        assert.strictEqual(itemOf(asked, subagentsRequest)?.turnId, first);
        assert.isNull(asked.turns[1]?.end ?? null);
        assert.strictEqual(itemOf(whole, subagentsRequest)?.closing, "completed");
        assert.isTrue(
          whole.items
            .filter((saved) => saved.turnId === second)
            .every((saved) => saved.subagent === null),
        );
        assert.include(harness.noted, "AnswerRequest");
      }),
  );

  it.effect(
    "a stop of the Turn that runs takes no answer to its request from then on, and that Turn's end closes the request, its work and its task as interrupted, and ends the stream",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, sessionId } = yield* withASecondTurnRunning(harness);
        yield* Queue.offer(harness.control, "holdsTheStop");
        yield* Queue.offer(harness.control, "works");
        yield* Queue.offer(harness.control, "asks");
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsRequest) !== undefined,
        );
        yield* client.StopTurn({ sessionId });
        const refused = yield* Effect.flip(
          client.AnswerRequest({ sessionId, itemId: subagentsRequest, answer: new Allow({}) }),
        );
        yield* Queue.offer(harness.control, "stopEnds");
        const whole = yield* untilWhole(
          client,
          sessionId,
          (now) =>
            now.turns[1]?.end?.reason === "interrupted" && itemOf(now, task)?.closing !== null,
        );

        assert.strictEqual(refused._tag === "AnswerRefused" && refused.reason, "noTurnWaiting");
        assert.strictEqual(itemOf(whole, subagentsRequest)?.closing, "interrupted");
        assert.strictEqual(itemOf(whole, subagentsCall)?.closing, "interrupted");
        assert.strictEqual(itemOf(whole, task)?.closing, "interrupted");
        assert.notInclude(harness.noted, "AnswerRequest");
      }),
  );

  it.effect(
    "the end of the Turn that started it leaves its work open, and the task's end closes what is still open as interrupted",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const client = yield* connect(yield* hostWith(harness));
        const project = yield* client.ProjectForFolder({ folder });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        yield* send(client, sessionId, startsASubagent);
        yield* untilWhole(client, sessionId, (whole) => whole.turns[0]?.end !== null);
        yield* Queue.offer(harness.control, "works");
        const working = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsCall) !== undefined,
        );
        yield* Queue.offer(harness.control, "ends");
        const whole = yield* untilWhole(
          client,
          sessionId,
          (now) => itemOf(now, task)?.closing === "completed",
        );

        assert.strictEqual(working.turns[0]?.end?.reason, "completed");
        assert.isNull(itemOf(working, subagentsCall)?.closing ?? null);
        assert.strictEqual(itemOf(whole, subagentsCall)?.closing, "interrupted");
        assert.strictEqual(itemOf(whole, subagentsCall)?.turnId, whole.turns[0]?.id);
      }),
  );

  it.effect(
    "Stop on its request while a later Turn runs stops the task, closes its request and its work as interrupted, and the Turn runs on",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, sessionId } = yield* withASecondTurnRunning(harness);
        yield* Queue.offer(harness.control, "works");
        yield* Queue.offer(harness.control, "asks");
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsRequest) !== undefined,
        );
        yield* client.StopBackgroundTask({ sessionId, itemId: task });
        const whole = yield* untilWhole(
          client,
          sessionId,
          (now) => itemOf(now, task)?.closing === "interrupted",
        );

        assert.strictEqual(itemOf(whole, subagentsRequest)?.closing, "interrupted");
        assert.strictEqual(itemOf(whole, subagentsCall)?.closing, "interrupted");
        assert.isNull(whole.turns[1]?.end ?? null);
        assert.deepStrictEqual(
          harness.noted.filter((input) => input.startsWith("Stop")),
          ["StopTask"],
        );
      }),
  );

  it.effect(
    "the tasks it starts while a later Turn runs are saved in the Turn that started it, stay open when it ends, and close each at its own end or Stop",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, first, sessionId } = yield* withASecondTurnRunning(harness);
        const closings = (whole: WholeSession) =>
          [task, subagentsCommand, subagentsWatch].map((id) => itemOf(whole, id)?.closing);
        yield* Queue.offer(harness.control, "works");
        yield* Queue.offer(harness.control, "leavesTwoRunning");
        yield* Queue.offer(harness.control, "ends");
        const outlived = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, task)?.closing === "completed",
        );
        yield* Queue.offer(harness.control, "watchEnds");
        const watchOver = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsWatch)?.closing === "completed",
        );
        yield* client.StopBackgroundTask({ sessionId, itemId: subagentsCommand });
        const whole = yield* untilWhole(
          client,
          sessionId,
          (now) => itemOf(now, subagentsCommand)?.closing === "interrupted",
        );

        assert.strictEqual(itemOf(outlived, subagentsCommand)?.turnId, first);
        assert.strictEqual(itemOf(outlived, subagentsCommand)?.subagent?.id, agentCall);
        assert.strictEqual(itemOf(outlived, subagentsCall)?.closing, "interrupted");
        assert.deepStrictEqual(closings(outlived), ["completed", null, null]);
        assert.deepStrictEqual(closings(watchOver), ["completed", null, "completed"]);
        assert.deepStrictEqual(closings(whole), ["completed", "interrupted", "completed"]);
        assert.isNull(whole.turns[1]?.end ?? null);
        assert.deepStrictEqual(
          harness.noted.filter((input) => input.startsWith("Stop")),
          ["StopTask"],
        );
      }),
  );

  it.effect(
    "woken after its end while a later Turn runs, it is open again in the Turn that started it, as are the request it opens and the tasks it starts, and it takes its Stop",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, first, sessionId } = yield* withASecondTurnRunning(harness);
        yield* Queue.offer(harness.control, "ends");
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, task)?.closing === "completed",
        );
        yield* Queue.offer(harness.control, "wakes");
        yield* Queue.offer(harness.control, "asks");
        yield* Queue.offer(harness.control, "leavesTwoRunning");
        const woken = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsWatch) !== undefined,
        );
        yield* client.StopBackgroundTask({ sessionId, itemId: task });
        const stopped = yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, task)?.closing === "interrupted",
        );

        assert.deepStrictEqual(
          [task, subagentsRequest, subagentsCommand, subagentsWatch].map((id) => [
            itemOf(woken, id)?.turnId,
            itemOf(woken, id)?.closing,
          ]),
          [
            [first, null],
            [first, null],
            [first, null],
            [first, null],
          ],
        );
        assert.isNull(woken.turns[1]?.end ?? null);
        assert.strictEqual(itemOf(stopped, subagentsRequest)?.closing, "interrupted");
        assert.isNull(itemOf(stopped, subagentsCommand)?.closing);
      }),
  );

  it.effect(
    "a request its subagent opens once its task has ended is passed over, and a message is still taken",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const client = yield* connect(yield* hostWith(harness));
        const project = yield* client.ProjectForFolder({ folder });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        yield* send(client, sessionId, startsASubagent);
        yield* untilWhole(client, sessionId, (whole) => whole.turns[0]?.end !== null);
        yield* Queue.offer(harness.control, "ends");
        yield* untilWhole(
          client,
          sessionId,
          (whole) => itemOf(whole, task)?.closing === "completed",
        );
        yield* Queue.offer(harness.control, "asks");
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        yield* send(client, sessionId, keepsGoing);
        const whole = yield* untilWhole(client, sessionId, (now) => now.turns.length === 2);

        assert.isUndefined(itemOf(whole, subagentsRequest));
        assert.include(harness.noted, "StartTurn");
      }),
  );
});

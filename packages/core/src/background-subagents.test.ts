/**
 * A subagent in the background behind the Host's connection: a real Host on a throwaway Data
 * Folder, asked as a Client asks, with a stand-in Harness Adapter whose subagent goes on working
 * after the Turn that started it and reports when the test says, also while a later Turn runs.
 * The Claude Code Harness Adapter's own tests play a recording of the real Claude Code; this
 * stand-in covers what those recordings hold no lines for.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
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

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";

const startsASubagent = "Start a subagent in the background.";
const keepsGoing = "Keep going until I stop you.";

const agentCall = SessionItemId.make("the-agent-call");
const task = SessionItemId.make("the-subagent-task");
const subagentsCall = SessionItemId.make("the-subagents-write");
const subagentsRequest = SessionItemId.make("the-subagents-request");
const ofTheSubagent = { id: agentCall, parent: null };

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
        answer: answered ? new Allow({}) : null,
      }),
    }),
    answered ? "completed" : null,
    ofTheSubagent,
  );

const ended = (reason: "completed" | "interrupted"): HarnessReport => ({
  _tag: "TurnEnded",
  reason,
  message: null,
  stopReason: null,
  usage: null,
});

const taken = (message: TurnStart["message"]): HarnessReport => ({
  _tag: "MessageTaken",
  id: message.id,
  rawId: null,
});

/** What the test has the stand-in's subagent do. */
type Control = "works" | "asks" | "ends";

/**
 * A Harness Adapter that, on `startsASubagent`, reports a subagent in the background, holds its
 * stream and ends the Turn; a next Turn's `keepsGoing` it answers and does not end until it is
 * stopped. The subagent starts a Write, asks for it and ends as the test says; an answer to its
 * request closes the request and the Write.
 */
const harnessWithASubagent = Effect.fnUntraced(function* () {
  const noted: Array<string> = [];
  const control = yield* Queue.unbounded<Control>();
  const onControl = (happened: Control): ReadonlyArray<HarnessReport> => {
    switch (happened) {
      case "works":
        return [write(null)];
      case "asks":
        return [request(false)];
      case "ends":
        return [subagentTask("completed")];
    }
  };
  const onInput = (input: StreamInput): ReadonlyArray<HarnessReport> => {
    noted.push(input._tag);
    switch (input._tag) {
      case "StartTurn":
        return [
          taken(input.message),
          item(SessionItemId.make(randomUUID()), new AnswerText({ text: "On it." }), "completed"),
        ];
      case "StopTurn":
        return [ended("interrupted")];
      case "AnswerRequest":
        return [request(true), write("completed")];
      case "StopTask":
        return [subagentTask("interrupted"), { _tag: "StreamHeld", held: false }];
      default:
        return [];
    }
  };
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.fromIterable([
      taken(start.message),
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
  return {
    noted,
    control,
    module: {
      id: "subagents",
      harnessAdapter: {
        name: "A Harness with subagents in the background",
        capabilities: ["messageWhileTurnRuns", "backgroundTasks"] as const,
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: true,
        askDeclarations: () => Effect.succeed(null),
        runTurn,
      },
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

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

/** Asks the Host for the Session until `done` holds for it. */
const until = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  done: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (done(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to the state awaited.");
});

const itemOf = (whole: WholeSession, id: SessionItemId) =>
  whole.items.find((saved) => saved.id === id);

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

/** A Session whose first Turn started the subagent and ended, and whose second Turn runs. */
const withASecondTurnRunning = Effect.fnUntraced(function* (
  harness: Effect.Success<ReturnType<typeof harnessWithASubagent>>,
) {
  const client = yield* connect(yield* hostWith(harness));
  const project = yield* client.ProjectForFolder({ folder });
  const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
  yield* send(client, sessionId, startsASubagent);
  yield* until(client, sessionId, (whole) => whole.turns[0]?.end !== null);
  yield* send(client, sessionId, keepsGoing);
  const running = yield* until(client, sessionId, (whole) => whole.turns.length === 2);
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
        const asked = yield* until(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsRequest) !== undefined,
        );
        yield* client.AnswerRequest({
          sessionId,
          itemId: subagentsRequest,
          answer: new Allow({}),
        });
        const whole = yield* until(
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
    "its request still takes its answer after the Turn that runs was stopped, and that Turn's end leaves its work open",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const { client, sessionId } = yield* withASecondTurnRunning(harness);
        yield* Queue.offer(harness.control, "works");
        yield* Queue.offer(harness.control, "asks");
        yield* until(client, sessionId, (whole) => itemOf(whole, subagentsRequest) !== undefined);
        yield* client.StopTurn({ sessionId });
        const stopped = yield* until(
          client,
          sessionId,
          (whole) => whole.turns[1]?.end?.reason === "interrupted",
        );
        yield* client.AnswerRequest({
          sessionId,
          itemId: subagentsRequest,
          answer: new Allow({}),
        });
        const whole = yield* until(
          client,
          sessionId,
          (now) => itemOf(now, subagentsRequest)?.closing === "completed",
        );

        assert.isNull(itemOf(stopped, subagentsCall)?.closing ?? null);
        assert.isNull(itemOf(stopped, subagentsRequest)?.closing ?? null);
        assert.isNull(itemOf(stopped, task)?.closing ?? null);
        assert.strictEqual(itemOf(whole, subagentsCall)?.closing, "completed");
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
        yield* until(client, sessionId, (whole) => whole.turns[0]?.end !== null);
        yield* Queue.offer(harness.control, "works");
        const working = yield* until(
          client,
          sessionId,
          (whole) => itemOf(whole, subagentsCall) !== undefined,
        );
        yield* Queue.offer(harness.control, "ends");
        const whole = yield* until(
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
        yield* until(client, sessionId, (whole) => itemOf(whole, subagentsRequest) !== undefined);
        yield* client.StopBackgroundTask({ sessionId, itemId: task });
        const whole = yield* until(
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
    "a request its subagent opens once its task has ended is passed over, and a message is still taken",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessWithASubagent();
        const client = yield* connect(yield* hostWith(harness));
        const project = yield* client.ProjectForFolder({ folder });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        yield* send(client, sessionId, startsASubagent);
        yield* until(client, sessionId, (whole) => whole.turns[0]?.end !== null);
        yield* Queue.offer(harness.control, "ends");
        yield* until(client, sessionId, (whole) => itemOf(whole, task)?.closing === "completed");
        yield* Queue.offer(harness.control, "asks");
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        yield* send(client, sessionId, keepsGoing);
        const whole = yield* until(client, sessionId, (now) => now.turns.length === 2);

        assert.isUndefined(itemOf(whole, subagentsRequest));
        assert.include(harness.noted, "StartTurn");
      }),
  );
});

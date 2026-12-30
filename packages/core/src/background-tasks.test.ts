/**
 * The Claude Code Harness Adapter's own tests play Background Tasks with a recording of the real
 * Claude Code; this stand-in covers what that recording holds no lines for.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { coreMigrations } from "./database/migrations.ts";
import type {
  HarnessAnswer,
  HarnessReport,
  StreamInput,
  TakingNotAnswered,
  TurnSettings,
  TurnStart,
} from "./harness-contract.ts";
import { databaseFileName, startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import {
  AnswerText,
  BackgroundTask,
  HarnessOption,
  modelOption,
  OptionValue,
  SessionId,
  SessionItemId,
  SlashCommand,
  thinkingLevelOption,
} from "./shapes.ts";
import type { Capability, SessionRow, SettingsOfSession, WholeSession } from "./shapes.ts";
import { samePicks } from "./sending/next-turn.ts";
import { settingsOf, untilDeclared } from "./test-support/settings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";

const startsACommand = "Start a command in the background.";
// The message of a next Turn that the stand-in takes only after a Turn of its own, which it had
// begun as the message was handed over.
const overtaken = "Take this after your own Turn.";
const startsTwoCommands = "Start two commands in the background.";
const runsUntilStopped = "Keep going until I stop you.";

const completed: HarnessReport = {
  _tag: "TurnEnded",
  reason: "completed",
  message: null,
  stopReason: null,
  usage: null,
};

const answer = (text: string): HarnessReport => ({
  _tag: "ItemReported",
  id: SessionItemId.make(randomUUID()),
  rawId: null,
  subagent: null,
  content: new AnswerText({ text }),
  closing: "completed",
});

const command = (endLine: string | null) =>
  new BackgroundTask({
    kind: "command",
    title: "Sleep a while",
    asked: "sleep 30",
    toolCall: null,
    activity: null,
    endLine,
    ranForMillis: endLine === null ? null : 30_000,
    startedAt: null,
  });

const taskReported = (
  id: SessionItemId,
  closing: "completed" | "interrupted" | null,
): HarnessReport => ({
  _tag: "ItemReported",
  id,
  rawId: `the-task-${id}`,
  subagent: null,
  content: command(closing === null ? null : "The command finished."),
  closing,
});

const taken = (message: Pick<TurnStart["message"], "id">): HarnessReport => ({
  _tag: "MessageTaken",
  id: message.id,
  rawId: null,
});

type Control = "commandEnds" | "streamEnds" | "heldWithNoTask";

/** The Slash Command the stand-in reports after it reports its stream held with no task. */
const heldMarker = "after-the-hold";

interface Step {
  readonly reports: ReadonlyArray<HarnessReport>;
  readonly ends: boolean;
}

const answered = (message: TurnStart["message"]): Step => ({
  reports: [taken(message), answer(message.text), completed],
  ends: false,
});

/** The Model and thinking level the stand-in declares, beside Default. */
const declared: HarnessAnswer = {
  slashCommands: [],
  declare: () => ({
    options: [
      new HarnessOption({
        id: modelOption,
        name: null,
        values: [new OptionValue({ id: "big", name: "Big" })],
      }),
      new HarnessOption({
        id: thinkingLevelOption,
        name: null,
        values: [new OptionValue({ id: "high", name: "High" })],
      }),
    ],
    unsupportedModes: [],
  }),
};

const taskingHarness = Effect.fnUntraced(function* (
  capabilities: ReadonlyArray<Capability>,
  takes?: (next: TurnSettings) => Effect.Effect<boolean, TakingNotAnswered>,
) {
  const noted: Array<string> = [];
  const startedIn: Array<string> = [];
  const starts: Array<TurnStart> = [];
  const asked: Array<TurnSettings> = [];
  const control = yield* Queue.unbounded<Control>();
  let task = SessionItemId.make(randomUUID());
  let second = SessionItemId.make(randomUUID());
  const open = new Set<SessionItemId>();
  let lateAfterTheStop = false;
  const held = (): HarnessReport => ({ _tag: "StreamHeld", held: open.size > 0 });
  const opening = (message: TurnStart["message"]): Step => {
    const started =
      message.text === startsACommand
        ? [task]
        : message.text === startsTwoCommands
          ? [task, second]
          : [];
    if (started.length === 0) {
      return answered(message);
    }
    for (const id of started) {
      open.add(id);
    }
    return {
      reports: [taken(message), ...started.map((id) => taskReported(id, null)), held(), completed],
      ends: false,
    };
  };
  const notedOf = (input: StreamInput): string => {
    switch (input._tag) {
      case "StartTurn":
        return `StartTurn ${input.message.text}`;
      case "StopTask":
        return `StopTask ${input.task === task ? "first" : "second"}`;
      default:
        return input._tag;
    }
  };
  const onInput = (input: StreamInput): Step => {
    noted.push(notedOf(input));
    switch (input._tag) {
      case "StopTask":
        open.delete(input.task);
        return { reports: [taskReported(input.task, "interrupted"), held()], ends: false };
      case "StartTurn":
        startedIn.push(`${input.permissionMode}${input.plan ? " with Plan" : ""}`);
        if (input.message.text === runsUntilStopped) {
          return {
            reports: [taken(input.message), answer(input.message.text)],
            ends: false,
          };
        }
        return input.message.text === overtaken
          ? {
              reports: [
                { _tag: "TurnStarted", turn: randomUUID(), task: null },
                answer("A Turn of the stand-in's own."),
                completed,
                taken(input.message),
                answer(input.message.text),
                completed,
              ],
              ends: false,
            }
          : opening(input.message);
      case "SendMessage":
        return {
          reports: [
            taken(input.message),
            answer(input.message.text),
            completed,
            { _tag: "StreamHeld", held: false },
          ],
          ends: false,
        };
      case "StopTurn":
        return {
          reports: [
            { ...completed, reason: "interrupted" },
            held(),
            ...(lateAfterTheStop
              ? [
                  taskReported(task, "completed"),
                  { _tag: "TurnStarted", turn: randomUUID(), task } satisfies HarnessReport,
                  answer("Late work."),
                  completed,
                ]
              : []),
          ],
          ends: false,
        };
      case "AnswerRequest":
      case "NameConversation":
        return { reports: [], ends: false };
    }
  };
  const onControl = (happened: Control): Step => {
    if (happened === "heldWithNoTask") {
      return {
        reports: [
          { _tag: "StreamHeld", held: true },
          {
            _tag: "SlashCommandsChanged",
            slashCommands: [
              new SlashCommand({
                name: heldMarker,
                description: "A command of the test's own",
                argumentHint: "",
                otherNames: [],
                origin: "user",
              }),
            ],
          },
        ],
        ends: false,
      };
    }
    return happened === "streamEnds"
      ? { reports: [], ends: true }
      : {
          reports: [
            taskReported(task, "completed"),
            { _tag: "TurnStarted", turn: randomUUID(), task },
            answer("The command finished."),
          ],
          ends: false,
        };
  };
  const reportsOf = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      task = SessionItemId.make(randomUUID());
      second = SessionItemId.make(randomUUID());
      open.clear();
      starts.push(start);
      startedIn.push(`${start.permissionMode}${start.plan ? " with Plan" : ""}`);
      return Stream.make(opening(start.message)).pipe(
        Stream.concat(
          inputs.pipe(
            Stream.map(onInput),
            Stream.merge(Stream.fromQueue(control).pipe(Stream.map(onControl))),
          ),
        ),
        Stream.takeUntil((step) => step.ends),
        Stream.flatMap((step) => Stream.fromIterable(step.reports)),
        Stream.ensuring(Effect.sync(() => noted.push("ended"))),
      );
    });
  // Like Claude Code's process, its stream takes a next Turn with the Permission Mode and picks it
  // opened with, whatever Plan is.
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => ({
    reports: reportsOf(start, inputs),
    takesTurn: (next: TurnSettings) =>
      Effect.andThen(
        Effect.sync(() => asked.push(next)),
        takes?.(next) ??
          Effect.sync(
            () =>
              next.permissionMode === start.permissionMode && samePicks(next.picks, start.picks),
          ),
      ),
  });
  return {
    noted,
    startedIn,
    starts,
    asked,
    control,
    task: () => task,
    second: () => second,
    /** Has a stop of the Turn answered with the task's end and a Turn of the stand-in's own after it. */
    reportsLateWorkAfterTheStop: () => {
      lateAfterTheStop = true;
    },
    module: {
      id: "tasking",
      harnessAdapter: () => ({
        name: "A Harness that runs commands in the background",
        capabilities,
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: true,
        askDeclarations: () => Effect.succeed(declared),
        runTurn,
      }),
    },
  };
});

const withTasks: ReadonlyArray<Capability> = ["messageWhileTurnRuns", "backgroundTasks"];

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-background-tasks-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostWith = (harness: Effect.Success<ReturnType<typeof taskingHarness>>) =>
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

const rowOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenList().pipe(Stream.runHead), (head): SessionRow | undefined =>
    Option.isSome(head) && head.value._tag === "WholeList"
      ? head.value.projects.flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
      : undefined,
  );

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

const untilSettings = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  done: (settings: SettingsOfSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    if (done(yield* settingsOf(client, sessionId))) {
      return;
    }
  }
  return assert.fail("The Session's settings did not come to the state awaited.");
});

const ended = (turns: number) => (whole: WholeSession) =>
  whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null);

const newSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

const taskOf = (whole: WholeSession) =>
  whole.items.find((item) => item.content._tag === "BackgroundTask");

const closingOf = (whole: WholeSession, task: SessionItemId) =>
  whole.items.find((item) => item.id === task)?.closing;

const present = <A>(value: A | undefined): A => value ?? assert.fail("Nothing was there.");

const stopsNoted = (noted: ReadonlyArray<string>) =>
  noted.filter((input) => input.startsWith("StopTask"));

describe("Background Tasks behind the Host's connection", () => {
  it.effect(
    "a Turn the Harness started by itself is saved without a user message, naming the task that opened it, and can be stopped",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));
        yield* Queue.offer(harness.control, "commandEnds");
        const running = yield* until(client, sessionId, (whole) => whole.turns.length === 2);
        const rowWhileItRuns = yield* rowOf(client, sessionId);

        yield* client.StopTurn({ sessionId });
        const whole = yield* until(client, sessionId, ended(2));

        const [first, second] = whole.turns;
        assert.deepStrictEqual(second?.harnessStarted?.task, harness.task());
        assert.isNull(running.turns[1]?.end ?? null);
        assert.strictEqual(rowWhileItRuns?.state, "working");
        assert.strictEqual(second?.end?.reason, "interrupted");
        assert.deepStrictEqual(second?.conversation, first?.conversation);
        assert.deepStrictEqual(
          whole.items.map((item) => [
            item.turnId === second?.id ? "second" : "first",
            item.content._tag,
            item.closing,
          ]),
          [
            ["first", "UserMessage", "completed"],
            ["first", "BackgroundTask", "completed"],
            ["second", "AnswerText", "completed"],
          ],
        );
        assert.include(harness.noted, "StopTurn");
      }),
  );

  it.effect("a Turn the Harness started by itself takes a message sent into it", () =>
    Effect.gen(function* () {
      const harness = yield* taskingHarness(withTasks);
      const client = yield* connect(yield* hostWith(harness));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, startsACommand);
      yield* until(client, sessionId, ended(1));
      yield* Queue.offer(harness.control, "commandEnds");
      yield* until(client, sessionId, (whole) => whole.turns.length === 2);

      const itemId = yield* send(client, sessionId, "And one more thing.");
      const whole = yield* until(client, sessionId, ended(2));

      const second = whole.turns[1];
      assert.strictEqual(second?.end?.reason, "completed");
      const sentInto = whole.items.find((item) => item.id === itemId);
      assert.strictEqual(sentInto?.turnId, second?.id);
      assert.strictEqual(sentInto?.closing, "completed");
      assert.include(harness.noted, "SendMessage");
    }),
  );

  it.effect(
    "a Slash Command sent while only a Background Task runs is sent, as the start of the next Turn",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));

        yield* send(client, sessionId, "/compact keep it short");
        const whole = yield* until(client, sessionId, ended(2));

        assert.include(harness.noted, "StartTurn /compact keep it short");
        assert.isNull(taskOf(whole)?.closing);
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "working");
      }),
  );

  it.effect(
    "a Turn the Harness started as a next Turn's message was handed to it is passed over, with its end, and the next Turn ends once, with what both answered",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));

        const itemId = yield* send(client, sessionId, overtaken);
        const whole = yield* until(client, sessionId, ended(2));

        const next = whole.turns[1];
        assert.isNull(next?.harnessStarted ?? null);
        assert.strictEqual(next?.end?.reason, "completed");
        assert.deepStrictEqual(
          whole.items
            .filter((item) => item.turnId === next?.id)
            .map((item) =>
              item.content._tag === "AnswerText" ? item.content.text : item.content._tag,
            ),
          ["UserMessage", "A Turn of the stand-in's own.", overtaken],
        );
        assert.strictEqual(whole.items.find((item) => item.id === itemId)?.rawId, null);
      }),
  );

  it.effect(
    "the stream's end closes its Background Tasks still open as cancelled, and the row no longer says working",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));

        yield* Queue.offer(harness.control, "streamEnds");
        const whole = yield* until(client, sessionId, (held) => taskOf(held)?.closing !== null);

        assert.strictEqual(taskOf(whole)?.closing, "cancelled");
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "idle");
      }),
  );

  it.effect(
    "one Background Task stopped closes as interrupted, and another task of the Session keeps running",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsTwoCommands);
        yield* until(client, sessionId, ended(1));

        yield* client.StopBackgroundTask({ sessionId, itemId: harness.task() });
        const whole = yield* until(
          client,
          sessionId,
          (held) => closingOf(held, harness.task()) !== null,
        );

        assert.strictEqual(closingOf(whole, harness.task()), "interrupted");
        assert.isNull(closingOf(whole, harness.second()));
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "working");
        assert.deepStrictEqual(stopsNoted(harness.noted), ["StopTask first"]);
      }),
  );

  it.effect(
    "Stop all while no Turn runs hands the Harness one stop for each open task, one after another and each once, every task closes as interrupted, and the stream stays open",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsTwoCommands);
        yield* until(client, sessionId, ended(1));

        yield* client.StopBackgroundTask({ sessionId, itemId: harness.task() });
        yield* client.StopAllBackgroundTasks({ sessionId });
        yield* client.StopBackgroundTask({ sessionId, itemId: harness.task() });
        const whole = yield* until(client, sessionId, (held) =>
          [harness.task(), harness.second()].every((task) => closingOf(held, task) !== null),
        );

        assert.strictEqual(closingOf(whole, harness.task()), "interrupted");
        assert.strictEqual(closingOf(whole, harness.second()), "interrupted");
        assert.deepStrictEqual(stopsNoted(harness.noted), ["StopTask first", "StopTask second"]);
        yield* client.StopAllBackgroundTasks({ sessionId });
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "idle");
        assert.notInclude(harness.noted, "ended");
      }),
  );

  it.effect(
    "a stop of the Turn while a Background Task runs ends the Turn as interrupted, which closes the task as interrupted and ends the stream, held as it is; the row no longer says working, and the next message is answered on a new stream",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));
        yield* send(client, sessionId, runsUntilStopped);
        yield* until(client, sessionId, (held) =>
          held.items.some(
            (item) => item.content._tag === "AnswerText" && item.content.text === runsUntilStopped,
          ),
        );

        yield* client.StopTurn({ sessionId });
        const whole = yield* until(
          client,
          sessionId,
          (held) => ended(2)(held) && taskOf(held)?.closing !== null,
        );
        const row = yield* rowOf(client, sessionId);
        const notedAtTheStop = [...harness.noted];
        yield* send(client, sessionId, "Hello.");
        const after = yield* until(client, sessionId, ended(3));

        assert.strictEqual(whole.turns[1]?.end?.reason, "interrupted");
        assert.strictEqual(taskOf(whole)?.closing, "interrupted");
        assert.strictEqual(row?.state, "idle");
        assert.deepStrictEqual(notedAtTheStop.slice(-2), ["StopTurn", "ended"]);
        assert.deepStrictEqual(stopsNoted(harness.noted), []);
        assert.strictEqual(after.turns[2]?.end?.reason, "completed");
        assert.strictEqual(harness.starts.length, 2);
      }),
  );

  it.effect(
    "what the Harness reports after the interrupted end of a Turn the user stopped, on a stream a Background Task holds, never reaches the Core, as the stream ends with that Turn: the task stays interrupted, no Turn of its own starts, and the next message is answered on a new stream",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));
        yield* send(client, sessionId, runsUntilStopped);
        yield* until(client, sessionId, (whole) => whole.turns.length === 2);
        harness.reportsLateWorkAfterTheStop();

        yield* client.StopTurn({ sessionId });
        yield* until(client, sessionId, (held) => ended(2)(held) && taskOf(held)?.closing !== null);
        yield* send(client, sessionId, "Hello.");
        const whole = yield* until(client, sessionId, ended(3));

        assert.deepStrictEqual(
          whole.turns.map((turn) => [turn.end?.reason, turn.harnessStarted]),
          [
            ["completed", null],
            ["interrupted", null],
            ["completed", null],
          ],
        );
        assert.strictEqual(taskOf(whole)?.closing, "interrupted");
        assert.isFalse(
          whole.items.some(
            (item) => item.content._tag === "AnswerText" && item.content.text === "Late work.",
          ),
        );
        assert.strictEqual(harness.starts.length, 2);
      }),
  );

  it.effect(
    "a stop of a Turn the Harness started by itself while another Background Task is open ends that task and the stream too",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsTwoCommands);
        yield* until(client, sessionId, ended(1));
        yield* Queue.offer(harness.control, "commandEnds");
        yield* until(client, sessionId, (whole) => whole.turns.length === 2);

        yield* client.StopTurn({ sessionId });
        const whole = yield* until(
          client,
          sessionId,
          (held) => ended(2)(held) && closingOf(held, harness.second()) !== null,
        );

        assert.deepStrictEqual(whole.turns[1]?.harnessStarted?.task, harness.task());
        assert.strictEqual(whole.turns[1]?.end?.reason, "interrupted");
        assert.strictEqual(closingOf(whole, harness.task()), "completed");
        assert.strictEqual(closingOf(whole, harness.second()), "interrupted");
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "idle");
        assert.include(harness.noted, "ended");
        assert.deepStrictEqual(stopsNoted(harness.noted), []);
      }),
  );

  it.effect(
    "one Background Task stopped on its row while a Turn runs closes as interrupted, and the Turn and the stream go on",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsTwoCommands);
        yield* until(client, sessionId, ended(1));
        yield* send(client, sessionId, runsUntilStopped);
        yield* until(client, sessionId, (whole) => whole.turns.length === 2);

        yield* client.StopBackgroundTask({ sessionId, itemId: harness.task() });
        const whole = yield* until(
          client,
          sessionId,
          (held) => closingOf(held, harness.task()) !== null,
        );

        assert.strictEqual(closingOf(whole, harness.task()), "interrupted");
        assert.isNull(closingOf(whole, harness.second()));
        assert.isNull(whole.turns[1]?.end ?? null);
        assert.strictEqual((yield* rowOf(client, sessionId))?.state, "working");
        assert.deepStrictEqual(stopsNoted(harness.noted), ["StopTask first"]);
        assert.notInclude(harness.noted, "StopTurn");
        assert.notInclude(harness.noted, "ended");
      }),
  );

  it.effect(
    "while a Background Task is open, a change of the Model, the thinking level and the Permission Mode is saved and ends no stream; a message the stream cannot take then is refused with its reason, is not saved, and no stream is started or ended; once the task was stopped, the same message is answered on a new stream",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* untilDeclared(client, sessionId);
        yield* send(client, sessionId, startsACommand);
        const first = yield* until(client, sessionId, ended(1));
        const task = present(taskOf(first)).id;

        const picks = { [modelOption]: "big", [thinkingLevelOption]: "high" };
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval", picks });
        const saved = (yield* settingsOf(client, sessionId)).settings;
        const notedAtTheChange = [...harness.noted];
        const itemId = SessionItemId.make(randomUUID());
        const refused = yield* Effect.flip(
          client.SendMessage({ sessionId, itemId, text: "Go on." }),
        );
        const whileOpen = yield* wholeOf(client, sessionId);
        const notedAtTheRefusal = [...harness.noted];
        yield* client.StopAllBackgroundTasks({ sessionId });
        yield* until(client, sessionId, (held) => (closingOf(held, task) ?? null) !== null);
        yield* client.SendMessage({ sessionId, itemId, text: "Go on." });
        const after = yield* until(client, sessionId, ended(2));

        assert.strictEqual(saved.permissionMode, "askForApproval");
        assert.deepStrictEqual(saved.picks, picks);
        assert.notInclude(notedAtTheChange, "ended");
        assert.strictEqual(
          refused._tag === "SendRefused" && refused.reason,
          "backgroundTasksRunning",
        );
        assert.deepStrictEqual(refused._tag === "SendRefused" ? refused.refusedFor : undefined, {
          _tag: "BackgroundTasks",
          itemIds: [task],
        });
        assert.isUndefined(whileOpen.items.find((item) => item.id === itemId));
        assert.strictEqual(whileOpen.turns.length, 1);
        assert.isNull(closingOf(whileOpen, task));
        assert.deepStrictEqual(notedAtTheRefusal, notedAtTheChange);
        assert.deepStrictEqual(harness.startedIn, ["fullAccess", "askForApproval"]);
        assert.deepStrictEqual(harness.starts.at(-1)?.picks, picks);
        assert.strictEqual(harness.noted.filter((noted) => noted === "ended").length, 1);
        assert.strictEqual(
          after.items.find((item) => item.id === itemId)?.turnId,
          after.turns[1]?.id,
        );
      }),
  );

  it.effect(
    "a stop of every Background Task while a message waits for its stream's no is not held up, and the message then opens a new stream",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = yield* taskingHarness(withTasks, () => Queue.take(answers));
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        const first = yield* until(client, sessionId, ended(1));
        const task = present(taskOf(first)).id;

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const itemId = SessionItemId.make(randomUUID());
        const sending = yield* Effect.forkChild(
          client.SendMessage({ sessionId, itemId, text: "Go on." }),
        );
        yield* until(client, sessionId, () => harness.asked.length === 1);
        yield* client.StopAllBackgroundTasks({ sessionId });
        yield* until(client, sessionId, (held) => (closingOf(held, task) ?? null) !== null);
        const stillAsking = sending.pollUnsafe() === undefined;
        yield* Queue.offerAll(answers, [false, false]);
        yield* Fiber.join(sending);
        const whole = yield* until(client, sessionId, ended(2));

        assert.isTrue(stillAsking);
        assert.strictEqual(harness.asked.length, 2);
        assert.strictEqual(closingOf(whole, task), "interrupted");
        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
        assert.deepStrictEqual(harness.startedIn, ["fullAccess", "askForApproval"]);
        assert.strictEqual(harness.noted.filter((noted) => noted === "ended").length, 1);
      }),
  );

  for (const [how, answer] of [
    ["gives no answer within its limit", Effect.never],
    [
      "fails to answer",
      Effect.fail<TakingNotAnswered>({ _tag: "TakingNotAnswered", message: "No answer." }),
    ],
  ] as const) {
    it.effect(
      `while a Background Task is open, a message to a stream that ${how} whether it takes the Turn is refused with its reason and is not saved`,
      () =>
        Effect.gen(function* () {
          const asked = yield* Deferred.make<void>();
          const harness = yield* taskingHarness(withTasks, () =>
            Effect.andThen(Deferred.succeed(asked, undefined), answer),
          );
          const client = yield* connect(yield* hostWith(harness));
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, startsACommand);
          yield* until(client, sessionId, ended(1));

          const itemId = SessionItemId.make(randomUUID());
          const sending = yield* Effect.forkChild(
            Effect.flip(client.SendMessage({ sessionId, itemId, text: "Go on." })),
          );
          yield* Deferred.await(asked);
          yield* TestClock.adjust("5 seconds");
          const refused = yield* Fiber.join(sending);
          const whole = yield* wholeOf(client, sessionId);

          assert.strictEqual(
            refused._tag === "SendRefused" && refused.reason,
            "backgroundTasksRunning",
          );
          assert.isUndefined(whole.items.find((item) => item.id === itemId));
          assert.strictEqual(whole.turns.length, 1);
          assert.notInclude(harness.noted, "ended");
        }),
    );
  }

  it.effect(
    "a yes given while the stream's Background Tasks were stopped is old: the stream is asked again, and its no then opens a new stream",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = yield* taskingHarness(withTasks, () => Queue.take(answers));
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        const first = yield* until(client, sessionId, ended(1));
        const task = present(taskOf(first)).id;

        const itemId = SessionItemId.make(randomUUID());
        const sending = yield* Effect.forkChild(
          client.SendMessage({ sessionId, itemId, text: "Go on." }),
        );
        yield* until(client, sessionId, () => harness.asked.length === 1);
        yield* client.StopAllBackgroundTasks({ sessionId });
        yield* until(client, sessionId, (held) => (closingOf(held, task) ?? null) !== null);
        yield* Queue.offerAll(answers, [true, false]);
        yield* Fiber.join(sending);
        const whole = yield* until(client, sessionId, ended(2));

        assert.strictEqual(harness.asked.length, 2);
        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
        assert.strictEqual(harness.starts.length, 2);
        assert.strictEqual(harness.noted.filter((noted) => noted === "ended").length, 1);
        assert.notInclude(harness.noted, "StartTurn Go on.");
      }),
  );

  it.effect(
    "a no given before the stream was held with no Background Task is old: the stream is asked again, and its yes keeps the Turn on it",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = yield* taskingHarness(withTasks, () => Queue.take(answers));
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* until(client, sessionId, ended(1));

        const itemId = SessionItemId.make(randomUUID());
        const sending = yield* Effect.forkChild(
          client.SendMessage({ sessionId, itemId, text: "Go on." }),
        );
        yield* until(client, sessionId, () => harness.asked.length === 1);
        yield* Queue.offer(harness.control, "heldWithNoTask");
        yield* untilSettings(client, sessionId, ({ declared }) =>
          declared.slashCommands.some((command) => command.name === heldMarker),
        );
        yield* Queue.offerAll(answers, [false, true]);
        yield* Fiber.join(sending);
        const whole = yield* until(client, sessionId, ended(2));

        assert.strictEqual(harness.asked.length, 2);
        assert.include(harness.noted, "StartTurn Go on.");
        assert.notInclude(harness.noted, "ended");
        assert.strictEqual(harness.starts.length, 1);
        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
      }),
  );

  it.effect(
    "while a Background Task is open, Plan switched on is carried by the next Turn on the task's stream, and a message with nothing changed is answered there too",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(withTasks);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));

        yield* send(client, sessionId, "Nothing changed.");
        yield* until(client, sessionId, ended(2));
        yield* client.ChangeSessionSettings({ sessionId, plan: true });
        yield* send(client, sessionId, "Plan first.");
        const whole = yield* until(client, sessionId, ended(3));

        assert.deepStrictEqual(harness.startedIn, [
          "fullAccess",
          "fullAccess",
          "fullAccess with Plan",
        ]);
        assert.notInclude(harness.noted, "ended");
        assert.isNull(taskOf(whole)?.closing);
      }),
  );

  it.effect(
    "a Harness Adapter without the Capability for background tasks has its Background Tasks and the Turns it starts by itself passed over, as in spec 3",
    () =>
      Effect.gen(function* () {
        const harness = yield* taskingHarness(["messageWhileTurnRuns"]);
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, startsACommand);
        yield* until(client, sessionId, ended(1));
        const rowAfterTheTurn = yield* rowOf(client, sessionId);

        yield* Queue.offer(harness.control, "commandEnds");
        yield* client.DescribeHost();
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(rowAfterTheTurn?.state, "idle");
        assert.isUndefined(taskOf(whole));
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(
          whole.items.map((item) => item.content._tag),
          ["UserMessage"],
        );
      }),
  );

  it.effect(
    "a Data Folder saved before Turns the Harness started opens, with no Turn of them",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayFolder;
        // The DM Bench of the Snapshots knew the first fifteen migrations.
        yield* Effect.scoped(
          startHost({
            dataFolder,
            port: 0,
            access,
            modules: [],
            migrations: coreMigrations.slice(0, 15),
          }),
        );
        const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        db.prepare("INSERT INTO projects (id, folder) VALUES ('a-project', ?)").run(folder);
        db.prepare(
          "INSERT INTO sessions (id, project_id, changed_at) VALUES (?, 'a-project', 1)",
        ).run(sessionId);
        db.prepare(
          `INSERT INTO harness_conversations (id, session_id, harness, conversation_id)
         VALUES ('a-conversation', ?, 'tasking', NULL)`,
        ).run(sessionId);
        db.prepare(
          `INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at, end_reason)
         VALUES ('a-turn', ?, 'a-conversation', 1000, 2000, 'completed')`,
        ).run(sessionId);
        db.close();

        const client = yield* connect(
          yield* startHost({ dataFolder, port: 0, access, modules: [] }),
        );
        const whole = yield* wholeOf(client, sessionId);

        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
        assert.isNull(whole.turns[0]?.harnessStarted ?? null);
      }),
  );
});

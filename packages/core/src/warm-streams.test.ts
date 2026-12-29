import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Queue,
  Redacted,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { connectToHost } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import type { HostClient } from "./client/connection.ts";
import type {
  HarnessAnswer,
  HarnessReport,
  StreamInput,
  TakingNotAnswered,
  TurnSettings,
  TurnStart,
} from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import {
  Allow,
  AnswerText,
  BackgroundTask,
  HarnessOption,
  HarnessRequest,
  modelOption,
  OptionValue,
  Permission,
  SessionItemId,
} from "./shapes.ts";
import type { SessionId, TurnEndReason, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";
import { untilDeclared } from "./test-support/settings.ts";

const access = Redacted.make("the-windows-access-for-this-test");

/** Its Turn runs until it is stopped or a message is sent into it. */
const worksOn = "Work on.";
/** Its Turn opens a Background Task and ends; the task's subagent then asks, while no Turn runs. */
const asksInTheBackground = "Ask in the background.";
/** Its Turn's end leaves the stream held. */
const holdsOn = "Hold on.";
/** Its Turn's end leaves the stream no longer held. */
const letsGo = "Let go.";
/** Its Turn runs on a held stream; a stop ends it, and then the stream is no longer held. */
const holdsAndWorksOn = "Hold on and work.";
/** The Harness Adapter ends its stream after the Turn's end, as when the Harness stopped. */
const dies = "Die.";
/** Its Turn is answered; the Harness Adapter then takes no input, and ends at the gate. */
const stalls = "Stall.";
/** Its Turn is answered; the Harness Adapter then takes its inputs only once the gate is open. */
const stallsThenReads = "Stall, then read.";
/** Handed by `StartTurn`, the Harness Adapter reports it never read and ends its stream. */
const neverRead = "Never read.";
/** As `neverRead`, once the gate is open. */
const neverReadAtTheGate = "Never read, at the gate.";
/** Never read by any stream, also as the message a stream opens with. */
const neverReadAnywhere = "Never read anywhere.";

const conversation = "the-conversation";

// A PNG's first bytes, then bytes of no meaning, as a test's image.
const png = () => {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};

const ended = (reason: TurnEndReason): HarnessReport => ({
  _tag: "TurnEnded",
  reason,
  message: null,
  stopReason: null,
  usage: null,
});

const taken = (id: SessionItemId): HarnessReport => ({ _tag: "MessageTaken", id, rawId: null });

const held = (on: boolean): HarnessReport => ({ _tag: "StreamHeld", held: on });

const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  taken(message.id),
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: message.text }),
    closing: "completed",
  },
  { _tag: "ResumePositionMoved", conversationId: conversation, position: randomUUID() },
  ended("completed"),
];

const agentCall = SessionItemId.make("2c4e6a8b-1d3f-4a5b-8c7d-9e0f1a2b3c4d");
const taskId = SessionItemId.make("7d9f1b3c-5e7a-4c2d-8b6f-0a1c3e5f7b9d");
const requestId = SessionItemId.make("5b0c1e7a-3f4d-4e2a-9c8b-7a6d5e4f3a2b");

const backgroundTask = (closing: "completed" | null): HarnessReport => ({
  _tag: "ItemReported",
  id: taskId,
  rawId: null,
  subagent: null,
  content: new BackgroundTask({
    kind: "subagent",
    title: "Ask later",
    asked: "ask",
    toolCall: agentCall,
    activity: null,
    endLine: null,
    ranForMillis: null,
    startedAt: null,
  }),
  closing,
});

const subagentsRequest = (answer: Allow | null): HarnessReport => ({
  _tag: "ItemReported",
  id: requestId,
  rawId: null,
  subagent: { id: agentCall, parent: null },
  content: new HarnessRequest({
    request: new Permission({
      tool: "Write",
      asked: "a.txt",
      toolCall: SessionItemId.make(randomUUID()),
      sentence: null,
      reason: null,
      blockedPath: null,
      answer,
    }),
  }),
  closing: answer === null ? null : "completed",
});

const declaresAModel: HarnessAnswer = {
  slashCommands: [],
  declare: () => ({
    options: [
      new HarnessOption({
        id: modelOption,
        name: null,
        values: [new OptionValue({ id: "big", name: "Big" })],
      }),
    ],
    unsupportedModes: [],
  }),
};

interface Step {
  readonly reports: ReadonlyArray<HarnessReport>;
  readonly ends: boolean;
}

const stepOf = (message: TurnStart["message"]): Step => {
  switch (message.text) {
    case worksOn:
      return { reports: [taken(message.id)], ends: false };
    case asksInTheBackground:
      return {
        reports: [
          taken(message.id),
          backgroundTask(null),
          ended("completed"),
          subagentsRequest(null),
        ],
        ends: false,
      };
    case holdsOn:
      return { reports: [held(true), ...answered(message)], ends: false };
    case letsGo:
      return { reports: [held(false), ...answered(message)], ends: false };
    case holdsAndWorksOn:
      return { reports: [held(true), taken(message.id)], ends: false };
    case dies:
      return { reports: answered(message), ends: true };
    case neverReadAnywhere:
      return { reports: [{ _tag: "MessageNeverRead", id: message.id }], ends: true };
    default:
      return { reports: answered(message), ends: false };
  }
};

/** What the test has the stand-in do by itself: start a Turn, end it, or end its stream. */
type Controlled = "startsATurn" | "endsItsTurn" | "ends";

const stepControlled = (happened: Controlled): Step => {
  switch (happened) {
    case "startsATurn":
      return { reports: [{ _tag: "TurnStarted", task: null }], ends: false };
    case "endsItsTurn":
      return { reports: [ended("completed")], ends: false };
    case "ends":
      return { reports: [], ends: true };
  }
};

const unread = (id: SessionItemId): Step => ({
  reports: [{ _tag: "MessageNeverRead", id }],
  ends: true,
});

/**
 * A Harness Adapter whose stream stays open after its Turns, as every one does, and that notes how
 * many streams it opened, began to end and had open at once; with `endingTakes`, a stream's end
 * takes that long, as a process that takes a while to stop. `gate` holds what waits for it.
 */
const warmHarness = (
  endingTakes: Duration.Input = Duration.zero,
  takes: (next: TurnSettings) => Effect.Effect<boolean, TakingNotAnswered> = () =>
    Effect.succeed(true),
) => {
  const seen = {
    opened: 0,
    ending: 0,
    open: 0,
    mostOpen: 0,
    inputs: new Array<string>(),
    asked: new Array<TurnSettings>(),
    startTurns: new Array<Extract<StreamInput, { readonly _tag: "StartTurn" }>>(),
  };
  const starts: Array<TurnStart> = [];
  const gate = Deferred.makeUnsafe<void>();
  const control = Effect.runSync(Queue.unbounded<Controlled>());
  const controlled = Stream.fromQueue(control).pipe(Stream.map(stepControlled));
  const afterTheStart = (input: StreamInput): Effect.Effect<Step> => {
    seen.inputs.push(input._tag === "StartTurn" ? `StartTurn ${input.message.text}` : input._tag);
    if (input._tag === "StartTurn") {
      seen.startTurns.push(input);
    }
    switch (input._tag) {
      case "StartTurn":
        if (input.message.text === neverReadAtTheGate) {
          return Effect.as(Deferred.await(gate), unread(input.message.id));
        }
        return Effect.succeed(
          input.message.text === neverRead ? unread(input.message.id) : stepOf(input.message),
        );
      case "SendMessage":
        return Effect.succeed({
          reports: [taken(input.message.id), ended("completed")],
          ends: false,
        });
      case "StopTurn": {
        const holding = starts.at(-1)?.message.text === holdsAndWorksOn;
        return Effect.succeed({
          reports: [ended("interrupted"), ...(holding ? [held(false)] : [])],
          ends: false,
        });
      }
      case "AnswerRequest":
        return Effect.succeed({
          reports: [subagentsRequest(new Allow({})), backgroundTask("completed")],
          ends: false,
        });
      default:
        return Effect.succeed({ reports: [], ends: false });
    }
  };
  const reportsOf = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => {
    const steps = inputs.pipe(Stream.mapEffect(afterTheStart));
    const atTheGate = Stream.fromEffectDrain(Deferred.await(gate));
    switch (start.message.text) {
      case stalls:
        return Stream.fromIterable(answered(start.message)).pipe(Stream.concat(atTheGate));
      case stallsThenReads:
        return Stream.fromIterable(answered(start.message)).pipe(
          Stream.concat(atTheGate),
          Stream.concat(
            steps.pipe(
              Stream.takeUntil((step) => step.ends),
              Stream.flatMap((step) => Stream.fromIterable(step.reports)),
            ),
          ),
        );
      default:
        return Stream.make(stepOf(start.message)).pipe(
          Stream.concat(Stream.merge(steps, controlled)),
          Stream.takeUntil((step) => step.ends),
          Stream.flatMap((step) => Stream.fromIterable(step.reports)),
        );
    }
  };
  const streamOf = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      seen.opened += 1;
      seen.open += 1;
      seen.mostOpen = Math.max(seen.mostOpen, seen.open);
      starts.push(start);
      return reportsOf(start, inputs).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            seen.ending += 1;
          }).pipe(
            Effect.andThen(Effect.sleep(endingTakes)),
            Effect.andThen(
              Effect.sync(() => {
                seen.open -= 1;
              }),
            ),
          ),
        ),
      );
    });
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => ({
    reports: streamOf(start, inputs),
    takesTurn: (next: TurnSettings) =>
      Effect.suspend(() => {
        seen.asked.push(next);
        return takes(next);
      }),
  });
  return {
    seen,
    starts,
    control,
    openTheGate: Deferred.succeed(gate, undefined),
    module: {
      id: "warm",
      harnessAdapter: () => ({
        name: "A Harness whose stream stays",
        capabilities: ["messageWhileTurnRuns", "backgroundTasks", "images"] as const,
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: false,
        askDeclarations: () => Effect.succeed(declaresAModel),
        runTurn,
      }),
    },
  };
};

type Harness = ReturnType<typeof warmHarness>;

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-warm-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostAt = (harness: Harness, dataFolder: string) =>
  startHost({ dataFolder, port: 0, access, modules: [harness.module] });

const hostWith = (harness: Harness) =>
  Effect.flatMap(throwawayDataFolder, (dataFolder) => hostAt(harness, dataFolder));

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const untilEnded = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null)) {
      return whole;
    }
  }
  return assert.fail(`The Session did not hold ${turns} ended Turns.`);
});

const untilTurns = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    if ((yield* wholeOf(client, sessionId)).turns.length === turns) {
      return;
    }
  }
  return assert.fail(`The Session did not hold ${turns} Turns.`);
});

const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

const newSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** The clock up to `millis` after the Host's start, where the Host started at 0. */
const toMillis = (millis: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => TestClock.adjust(millis - now));

// The Host's stop waits for its streams on Effect's clock, which a stream's end with `endingTakes`
// needs moved.
const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
});

const isOpen = (client: HostClient, harness: Harness) =>
  Effect.map(client.DescribeHost(), () => harness.seen.open === 1);

const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason ?? null);

/** A Host closed by the test, or at the test's end, moving the clock while it stops. */
const hostOfItsOwn = Effect.fnUntraced(function* (harness: Harness, dataFolder?: string) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(run));
  const host = yield* (
    dataFolder === undefined ? hostWith(harness) : hostAt(harness, dataFolder)
  ).pipe(Scope.provide(run));
  const client = yield* connect(host);
  return { host, client, run, stopHost: stopHostMovingClock(run) };
});

/** Waits until a delete of the Session has begun: a change of its settings is refused as gone. */
const untilDeleting = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const changed = yield* Effect.exit(client.ChangeSessionSettings({ sessionId }));
    const refused = Exit.isFailure(changed) ? Cause.findErrorOption(changed.cause) : Option.none();
    if (
      Option.isSome(refused) &&
      refused.value._tag === "SettingsRefused" &&
      refused.value.reason === "sessionNotFound"
    ) {
      return;
    }
  }
  return assert.fail("No delete of the Session began.");
});

const refusalOf = (sent: Exit.Exit<unknown, { readonly _tag: string }>) => {
  const refused = Exit.isFailure(sent) ? Cause.findErrorOption(sent.cause) : Option.none();
  return Option.isSome(refused) && "reason" in refused.value ? refused.value.reason : undefined;
};

const untilRequestIs = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  closing: "completed" | null,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    const found = whole.items.find((item) => item.id === requestId);
    if (found !== undefined && found.closing === closing) {
      return;
    }
  }
  return assert.fail("The Harness Request did not come to the state awaited.");
});

describe("a Session's stream between its Turns", () => {
  it.effect(
    "a second Turn is answered on the stream the first opened: the Harness Adapter opened one stream",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);

        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        const afterTheFirst = harness.seen.open;
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(afterTheFirst, 1);
        assert.strictEqual(harness.seen.opened, 1);
        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Hello again."]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a change of what the Session is set to ends no stream, and a Harness Adapter that says its stream takes every Turn has the next Turn on it, asked and started with what the Session is set to now, its picks among it",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* untilDeclared(client, sessionId);
        yield* client.ChangeSessionSettings({
          sessionId,
          permissionMode: "askForApproval",
          picks: { [modelOption]: "big" },
        });
        const endingAtTheChange = harness.seen.ending;
        yield* send(client, sessionId, "Hello again.");
        yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(endingAtTheChange, 0);
        assert.deepStrictEqual(harness.seen.asked, [
          { permissionMode: "askForApproval", plan: false, picks: { [modelOption]: "big" } },
        ]);
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.ending, 0);
        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Hello again."]);
        assert.deepStrictEqual(
          harness.seen.startTurns.map(({ permissionMode, picks }) => ({ permissionMode, picks })),
          [{ permissionMode: "askForApproval", picks: { [modelOption]: "big" } }],
        );
      }),
  );

  it.effect(
    "a change the stream cannot take, as its Harness Adapter says, ends no stream until the next message, which is answered on a new stream that resumes once the old one has ended",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness("2 seconds", (next) =>
          Effect.succeed(next.permissionMode === "fullAccess"),
        );
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const endingAtTheChange = harness.seen.ending;
        yield* send(client, sessionId, "Hello again.");
        yield* untilSeen(client, () => harness.seen.ending === 1);
        const openedWhileEnding = harness.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(endingAtTheChange, 0);
        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(harness.seen.inputs, []);
        assert.strictEqual(harness.starts[1]?.permissionMode, "askForApproval");
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a stop of a running Turn in another Session is not held up while a message waits for its stream's answer",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const asking = yield* newSession(client);
        const other = yield* newSession(client);
        yield* send(client, asking, "Hello.");
        yield* untilEnded(client, asking, 1);
        yield* send(client, other, worksOn);
        yield* untilTurns(client, other, 1);

        const sending = yield* Effect.forkChild(send(client, asking, "Hello again."));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* client.StopTurn({ sessionId: other });
        const stopped = yield* untilEnded(client, other, 1);
        const stillAsking = sending.pollUnsafe() === undefined;
        yield* stopHost;

        assert.deepStrictEqual(endsOf(stopped), ["interrupted"]);
        assert.isTrue(stillAsking);
      }),
  );

  it.effect(
    "the Host's stop is not held up by a message that waits for its stream's answer, and that message is not saved",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () => Effect.never);
        const dataFolder = yield* throwawayDataFolder;
        const { client, run } = yield* hostOfItsOwn(harness, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const before = yield* Clock.currentTimeMillis;
        yield* Effect.forkChild(Effect.exit(send(client, sessionId, "Hello again.")));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* Scope.close(run, Exit.void);
        const clockAtTheStop = yield* Clock.currentTimeMillis;
        const again = yield* hostOfItsOwn(warmHarness(), dataFolder);
        const whole = yield* wholeOf(again.client, sessionId);
        yield* again.stopHost;

        assert.strictEqual(clockAtTheStop, before);
        assert.strictEqual(harness.seen.open, 0);
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(
          whole.items.flatMap((item) =>
            item.content._tag === "UserMessage" ? [item.content.text] : [],
          ),
          ["Hello."],
        );
      }),
  );

  it.effect(
    "a delete of the Session is not held up by a message that waits for its stream's answer, which is then refused",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const before = yield* Clock.currentTimeMillis;
        const sending = yield* Effect.forkChild(
          Effect.exit(send(client, sessionId, "Hello again.")),
        );
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* client.DeleteSession({ sessionId });
        const sent = yield* Fiber.join(sending);
        const clockAtTheDelete = yield* Clock.currentTimeMillis;
        yield* stopHost;

        assert.strictEqual(refusalOf(sent), "sessionNotFound");
        assert.strictEqual(clockAtTheDelete, before);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a delete of a Session with stored images is not held up by a message with an image that waits for its stream's answer",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () => Effect.never);
        const { client, host, stopHost } = yield* hostOfItsOwn(harness);
        const images = hostImagesOf({ url: host.url, access });
        const asking = yield* newSession(client);
        const deleted = yield* newSession(client);
        yield* send(client, asking, "Hello.");
        yield* untilEnded(client, asking, 1);
        const kept = yield* images.store(png());
        yield* client.SendMessage({
          sessionId: deleted,
          itemId: SessionItemId.make(randomUUID()),
          text: "Look.",
          images: [kept.id],
        });
        yield* untilEnded(client, deleted, 1);

        const withImage = yield* images.store(png());
        const sending = yield* Effect.forkChild(
          client.SendMessage({
            sessionId: asking,
            itemId: SessionItemId.make(randomUUID()),
            text: "And this.",
            images: [withImage.id],
          }),
        );
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* client.DeleteSession({ sessionId: deleted });
        const stillAsking = sending.pollUnsafe() === undefined;
        yield* stopHost;

        assert.isTrue(stillAsking);
      }),
  );

  it.effect(
    "a message whose image is removed while its stream is asked is refused, and nothing is saved",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = warmHarness(Duration.zero, () => Queue.take(answers));
        const dataFolder = yield* throwawayDataFolder;
        const { client, host, stopHost } = yield* hostOfItsOwn(harness, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const image = yield* hostImagesOf({ url: host.url, access }).store(png());
        const itemId = SessionItemId.make(randomUUID());
        const sending = yield* Effect.forkChild(
          Effect.exit(client.SendMessage({ sessionId, itemId, text: "Look.", images: [image.id] })),
        );
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        rmSync(join(dataFolder, filesFolderName, image.id));
        yield* Queue.offer(answers, true);
        const sent = yield* Fiber.join(sending);
        const whole = yield* wholeOf(client, sessionId);
        yield* stopHost;

        assert.strictEqual(refusalOf(sent), "imageNotFound");
        assert.isUndefined(whole.items.find((item) => item.id === itemId));
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(harness.seen.inputs, []);
      }),
  );

  it.effect(
    "a message whose stream's answer outlasts the limit in a part it cannot be interrupted in is given up at the limit",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () =>
          Effect.as(Effect.uninterruptible(Effect.sleep("1 minute")), true),
        );
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        const clockAtTheAnswer = yield* Clock.currentTimeMillis;
        yield* stopHost;

        assert.isBelow(clockAtTheAnswer, 60_000);
        assert.strictEqual(harness.seen.opened, 2);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "settings changed while the stream is asked are asked again, as often as they change, and a stream that says yes to each keeps the Turn",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = warmHarness(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        for (const [asked, permissionMode] of [
          [1, "askForApproval"],
          [2, "fullAccess"],
          [3, "askForApproval"],
        ] as const) {
          yield* untilSeen(client, () => harness.seen.asked.length === asked);
          yield* client.ChangeSessionSettings({ sessionId, permissionMode });
          yield* Queue.offer(answers, true);
        }
        yield* untilSeen(client, () => harness.seen.asked.length === 4);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(sending);
        yield* untilEnded(client, sessionId, 2);
        const { ending, opened } = harness.seen;
        yield* stopHost;

        assert.deepStrictEqual(
          harness.seen.asked.map(({ permissionMode }) => permissionMode),
          ["fullAccess", "askForApproval", "fullAccess", "askForApproval"],
        );
        assert.strictEqual(opened, 1);
        assert.strictEqual(ending, 0);
        assert.deepStrictEqual(
          harness.seen.startTurns.map(({ permissionMode }) => permissionMode),
          ["askForApproval"],
        );
      }),
  );

  it.effect(
    "a message whose stream started a Turn by itself while it was asked goes into that Turn",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = warmHarness(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* Queue.offer(harness.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(answers, true);
        const itemId = yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
        assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
        assert.deepStrictEqual(harness.seen.inputs, ["SendMessage"]);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "an answer given before a Turn the stream started by itself ran and ended is old, and the stream is asked again",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = warmHarness(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* Queue.offer(harness.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);
        yield* Queue.offer(harness.control, "endsItsTurn");
        yield* untilEnded(client, sessionId, 2);
        yield* Queue.offer(answers, true);
        yield* untilSeen(client, () => harness.seen.asked.length === 2);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.deepStrictEqual(endsOf(whole), ["completed", "completed", "completed"]);
        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Hello again."]);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a stream that ends by itself while it is asked is followed by a new one, which takes the message",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness(Duration.zero, () => Effect.never);
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        yield* Queue.offer(harness.control, "ends");
        yield* Fiber.join(sending);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.message.text, "Hello again.");
      }),
  );

  it.effect("a message whose sender went away while its stream was asked is not saved", () =>
    Effect.gen(function* () {
      const givenUp = yield* Deferred.make<void>();
      const harness = warmHarness(Duration.zero, () =>
        Effect.onInterrupt(Effect.never, () => Deferred.succeed(givenUp, undefined)),
      );
      const { client, stopHost } = yield* hostOfItsOwn(harness);
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);

      const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
      yield* untilSeen(client, () => harness.seen.asked.length === 1);
      yield* Fiber.interrupt(sending);
      yield* Deferred.await(givenUp);
      for (let asked = 0; asked < 100; asked += 1) {
        yield* client.DescribeHost();
      }
      const whole = yield* wholeOf(client, sessionId);
      const clockAtTheEnd = yield* Clock.currentTimeMillis;
      yield* stopHost;

      assert.strictEqual(whole.turns.length, 1);
      assert.strictEqual(clockAtTheEnd, 0);
      assert.deepStrictEqual(harness.seen.inputs, []);
      assert.strictEqual(harness.seen.asked.length, 1);
    }),
  );

  it.effect(
    "a second message of the Session waits while the first asks its stream, and both are taken in their order",
    () =>
      Effect.gen(function* () {
        const answers = yield* Queue.unbounded<boolean>();
        const harness = warmHarness(Duration.zero, () => Queue.take(answers));
        const { client, stopHost } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const first = yield* Effect.forkChild(send(client, sessionId, worksOn));
        yield* untilSeen(client, () => harness.seen.asked.length === 1);
        const second = yield* Effect.forkChild(send(client, sessionId, "Second."));
        for (let asked = 0; asked < 100; asked += 1) {
          yield* client.DescribeHost();
        }
        const whileTheFirstAsks = yield* wholeOf(client, sessionId);
        yield* Queue.offer(answers, true);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(whileTheFirstAsks.turns.length, 1);
        assert.strictEqual(harness.seen.asked.length, 1);
        assert.deepStrictEqual(
          whole.items.flatMap((item) =>
            item.content._tag === "UserMessage" ? [item.content.text] : [],
          ),
          ["Hello.", worksOn, "Second."],
        );
        assert.deepStrictEqual(harness.seen.inputs, [`StartTurn ${worksOn}`, "SendMessage"]);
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
      `a Harness Adapter that ${how} whether its stream takes the next Turn has the Turn on a new stream`,
      () =>
        Effect.gen(function* () {
          const harness = warmHarness(Duration.zero, () => answer);
          const client = yield* connect(yield* hostWith(harness));
          const sessionId = yield* newSession(client);
          yield* send(client, sessionId, "Hello.");
          yield* untilEnded(client, sessionId, 1);

          const sending = yield* Effect.forkChild(send(client, sessionId, "Hello again."));
          yield* untilSeen(client, () => harness.seen.asked.length === 1);
          yield* TestClock.adjust("5 seconds");
          yield* Fiber.join(sending);
          const whole = yield* untilEnded(client, sessionId, 2);

          assert.strictEqual(harness.seen.opened, 2);
          assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        }),
    );
  }

  it.effect(
    "a stream whose Turn ended a second after the Host's start is still open at the sweep after 30 minutes and ended by 35, and a message after that opens a new one that resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* TestClock.adjust("1 second");
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("30 minutes");
        const atThirty = yield* isOpen(client, harness);
        yield* TestClock.adjust("5 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isTrue(atThirty);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.isString(harness.starts[1]?.resume?.resumeAt);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.deepStrictEqual(whole.turns[1]?.conversation, whole.turns[0]?.conversation);
      }),
  );

  it.effect(
    "a sweep that finds a stream's last work exactly 30 minutes back ends it, as Orca's does",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* toMillis(Duration.toMillis(Duration.minutes(30)) - 1);
        const justBefore = yield* isOpen(client, harness);
        yield* TestClock.adjust("1 millis");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(justBefore);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Turn runs on it, and its idle time counts anew from the Turn's end",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileRunning = yield* isOpen(client, harness);
        yield* send(client, sessionId, "And that.");
        yield* untilEnded(client, sessionId, 1);
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileRunning);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a stream is not ended for being idle while a Harness Request waits, with no Turn running and nothing held, and its idle time counts anew from the answer",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, asksInTheBackground);
        yield* untilEnded(client, sessionId, 1);
        yield* untilRequestIs(client, sessionId, null);

        yield* TestClock.adjust("42 minutes");
        const whileAsking = yield* isOpen(client, harness);
        yield* client.AnswerRequest({ sessionId, itemId: requestId, answer: new Allow({}) });
        yield* untilRequestIs(client, sessionId, "completed");
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileAsking);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a held stream, as while a Background Task is open, is not ended for being idle, and its idle time counts anew from when it is no longer held",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, holdsOn);
        yield* untilEnded(client, sessionId, 1);

        yield* TestClock.adjust("42 minutes");
        const whileHeld = yield* isOpen(client, harness);
        yield* send(client, sessionId, letsGo);
        yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.isTrue(whileHeld);
        assert.isTrue(twentyNineAfter);
        assert.strictEqual(harness.seen.opened, 1);
      }),
  );

  it.effect(
    "a stopped Turn ends the stream it ran on, and the next message opens a new one; on a held stream it does not",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const stopped = yield* newSession(client);
        yield* send(client, stopped, worksOn);
        yield* untilTurns(client, stopped, 1);
        yield* client.StopTurn({ sessionId: stopped });
        yield* untilEnded(client, stopped, 1);
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* send(client, stopped, "Hello.");
        const afterTheStop = yield* untilEnded(client, stopped, 2);

        const held = yield* newSession(client);
        yield* send(client, held, holdsOn);
        yield* untilEnded(client, held, 1);
        yield* send(client, held, worksOn);
        yield* untilTurns(client, held, 2);
        yield* client.StopTurn({ sessionId: held });
        const heldAfterTheStop = yield* untilEnded(client, held, 2);
        const openAfterTheStop = harness.seen.open;

        assert.deepStrictEqual(endsOf(afterTheStop), ["interrupted", "completed"]);
        assert.deepStrictEqual(endsOf(heldAfterTheStop), ["completed", "interrupted"]);
        assert.strictEqual(openAfterTheStop, 2);
        assert.strictEqual(harness.seen.opened, 3);
      }),
  );

  it.effect(
    "a stream held as its stopped Turn ends stays open once it is no longer held, until its idle time",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* TestClock.adjust("1 second");
        yield* send(client, sessionId, holdsAndWorksOn);
        yield* untilTurns(client, sessionId, 1);

        yield* client.StopTurn({ sessionId });
        const whole = yield* untilEnded(client, sessionId, 1);
        const afterTheStop = yield* isOpen(client, harness);
        yield* TestClock.adjust("29 minutes");
        const twentyNineAfter = yield* isOpen(client, harness);
        yield* TestClock.adjust("6 minutes");
        yield* untilSeen(client, () => harness.seen.open === 0);

        assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
        assert.isTrue(afterTheStop);
        assert.isTrue(twentyNineAfter);
      }),
  );

  it.effect(
    "a stream its Harness Adapter ends while no Turn runs is followed by a new one at the next message, which resumes the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, dies);
        yield* untilEnded(client, sessionId, 1);
        yield* untilSeen(client, () => harness.seen.open === 0);

        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect("a delete and the Host's stop each end an idle stream", () =>
    Effect.gen(function* () {
      const harness = warmHarness();
      const { client, stopHost } = yield* hostOfItsOwn(harness);
      const deleted = yield* newSession(client);
      const left = yield* newSession(client);
      yield* send(client, deleted, "Hello.");
      yield* untilEnded(client, deleted, 1);
      yield* send(client, left, "Hello.");
      yield* untilEnded(client, left, 1);
      const openBefore = harness.seen.open;

      yield* client.DeleteSession({ sessionId: deleted });
      const afterTheDelete = harness.seen.open;
      yield* stopHost;

      assert.strictEqual(openBefore, 2);
      assert.strictEqual(afterTheDelete, 1);
      assert.strictEqual(harness.seen.open, 0);
    }),
  );
});

describe("a message handed to a stream whose Harness never read it", () => {
  it.effect(
    "is handed once more, to a new stream that resumes, and answered there, where the Harness Adapter reports it never read; one that new stream never reads either ends its Turn as failed",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        const handedAgain = yield* send(client, sessionId, neverRead);
        const answeredOnce = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.seen.open === 1);
        const openedThen = harness.seen.opened;
        const again = harness.starts[1];
        yield* send(client, sessionId, neverReadAnywhere);
        const failed = yield* untilEnded(client, sessionId, 3);

        assert.strictEqual(openedThen, 2);
        assert.deepStrictEqual(again?.message.id, handedAgain);
        assert.strictEqual(again?.resume?.conversationId, conversation);
        assert.deepStrictEqual(endsOf(answeredOnce), ["completed", "completed"]);
        assert.deepStrictEqual(
          answeredOnce.items
            .filter((item) => item.content._tag === "UserMessage")
            .map((item) => item.id),
          [answeredOnce.items[0]?.id, handedAgain],
        );
        assert.deepStrictEqual(endsOf(failed), ["completed", "completed", "failed"]);
        assert.strictEqual(harness.seen.opened, 3);
        assert.deepStrictEqual(harness.starts[2]?.message.id, failed.items.at(-1)?.id);
      }),
  );

  it.effect(
    "is handed once more when the stream ended before its Harness Adapter took it from the stream, with no report of the adapter's",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stalls);
        yield* untilEnded(client, sessionId, 1);

        const handed = yield* send(client, sessionId, "Hello again.");
        yield* client.DescribeHost();
        const takenByThen = [...harness.seen.inputs];
        yield* harness.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(takenByThen, []);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.starts[1]?.message.id, handed);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "takes a further message sent into its Turn meanwhile to the new stream as well, where it is answered",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => harness.seen.inputs.length === 1);

        const further = yield* send(client, sessionId, "And this.");
        yield* harness.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        const message = whole.items.find((item) => item.id === further);
        assert.strictEqual(harness.seen.opened, 2);
        assert.deepStrictEqual(harness.seen.inputs.slice(1), ["SendMessage"]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
        assert.strictEqual(message?.closing, "completed");
      }),
  );

  it.effect(
    "is not handed over once the user stopped its Turn, which ends as interrupted, and the next message opens a new stream",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => harness.seen.inputs.length === 1);

        yield* client.StopTurn({ sessionId });
        yield* harness.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.seen.open === 0);
        const openedByThen = harness.seen.opened;
        yield* send(client, sessionId, "Hello again.");
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
        assert.strictEqual(openedByThen, 1);
        assert.strictEqual(harness.seen.opened, 2);
      }),
  );

  it.effect(
    "is not handed over once a delete of its Session began, which removes the Session with no stream left",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => harness.seen.inputs.length === 1);

        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        yield* harness.openTheGate;
        yield* Fiber.join(deleting);

        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.open, 0);
      }),
  );

  it.effect(
    "is not handed over once the Host stops, also when the Harness Adapter reports it never read during the stop, which leaves no stream open",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const { client, run } = yield* hostOfItsOwn(harness);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverReadAtTheGate);
        yield* untilSeen(client, () => harness.seen.inputs.length === 1);

        // Halfway into the time the Host's stop gives its streams to end.
        const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
        for (let step = 0; step < 30; step += 1) {
          yield* TestClock.adjust("100 millis");
        }
        yield* harness.openTheGate;
        while (stopping.pollUnsafe() === undefined) {
          yield* TestClock.adjust("100 millis");
        }

        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.open, 0);
      }),
  );

  it.effect(
    "takes a further message queued behind it, before the Harness Adapter took either, to the new stream, where it is answered",
    () =>
      Effect.gen(function* () {
        const harness = warmHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, stallsThenReads);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, neverRead);
        const further = yield* send(client, sessionId, "And this.");

        yield* harness.openTheGate;
        const whole = yield* untilEnded(client, sessionId, 2);

        const message = whole.items.find((item) => item.id === further);
        assert.strictEqual(harness.seen.opened, 2);
        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Never read.", "SendMessage"]);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
        assert.strictEqual(message?.turnId, whole.turns[1]?.id);
        assert.strictEqual(message?.closing, "completed");
      }),
  );
});

describe("a message, a stop, a delete and the idle sweep around a Turn's start", () => {
  // Just before the sweep at 35 minutes, which ends a stream whose Turn ended a second after the
  // Host's start, where each stream's end takes a second.
  const atTheSweep = Effect.fnUntraced(function* () {
    const harness = warmHarness("1 second");
    const { client, stopHost } = yield* hostOfItsOwn(harness);
    const sessionId = yield* newSession(client);
    yield* TestClock.adjust("1 second");
    yield* send(client, sessionId, "Hello.");
    yield* untilEnded(client, sessionId, 1);
    yield* toMillis(Duration.toMillis(Duration.minutes(35)) - 1);
    const sweepEndsIt = Effect.andThen(
      TestClock.adjust("1 millis"),
      untilSeen(client, () => harness.seen.ending === 1),
    );
    return { harness, client, sessionId, stopHost, sweepEndsIt };
  });

  it.effect(
    "a message just before the sweep runs on the open stream, which the sweep then keeps",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* TestClock.adjust("1 second");
        const openAfterTheSweep = yield* isOpen(client, harness);
        const endingAfterTheSweep = harness.seen.ending;
        yield* stopHost;

        assert.isTrue(openAfterTheSweep);
        assert.strictEqual(endingAfterTheSweep, 0);
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a message once the sweep began to end the stream opens a new one only once the old one has ended",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost, sweepEndsIt } = yield* atTheSweep();

        yield* sweepEndsIt;
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = harness.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "completed"]);
      }),
  );

  it.effect(
    "a stop just after a message on the open stream ends that Turn and the stream, and a message then waits for the stream's end",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.seen.ending === 1);
        yield* send(client, sessionId, "Hello again.");
        const openedWhileEnding = harness.seen.opened;
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.strictEqual(openedWhileEnding, 1);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message right after a stopped Turn's end, before the stream's end began, opens a new stream once the old one has ended",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        yield* client.StopTurn({ sessionId });
        yield* untilEnded(client, sessionId, 2);
        yield* send(client, sessionId, "Hello again.");
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 3);
        yield* stopHost;

        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Work on.", "StopTurn"]);
        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted", "completed"]);
      }),
  );

  it.effect(
    "a message and a stop once the sweep began to end the stream stop the Turn waiting for it, and no two streams are open",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost, sweepEndsIt } = yield* atTheSweep();

        yield* sweepEndsIt;
        yield* send(client, sessionId, worksOn);
        yield* client.StopTurn({ sessionId });
        yield* TestClock.adjust("2 seconds");
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* TestClock.adjust("2 seconds");
        yield* untilSeen(client, () => harness.seen.open === 0);
        yield* stopHost;

        assert.strictEqual(harness.seen.opened, 2);
        assert.strictEqual(harness.seen.mostOpen, 1);
        assert.deepStrictEqual(endsOf(whole), ["completed", "interrupted"]);
      }),
  );

  it.effect(
    "a delete once the sweep began to end the stream waits for its end, and a message after the delete began is refused",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost, sweepEndsIt } = yield* atTheSweep();

        yield* sweepEndsIt;
        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        const refused = refusalOf(yield* Effect.exit(send(client, sessionId, "Still there?")));
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(deleting);
        yield* stopHost;

        assert.strictEqual(refused, "sessionNotFound");
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.open, 0);
        assert.strictEqual(harness.seen.mostOpen, 1);
      }),
  );

  it.effect(
    "a delete just after a message on the open stream, before the sweep, stops that Turn and ends the stream, and the sweep finds none",
    () =>
      Effect.gen(function* () {
        const { client, harness, sessionId, stopHost } = yield* atTheSweep();

        yield* send(client, sessionId, worksOn);
        yield* untilTurns(client, sessionId, 2);
        const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
        yield* untilDeleting(client, sessionId);
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(deleting);
        yield* TestClock.adjust("5 minutes");
        yield* stopHost;

        assert.deepStrictEqual(harness.seen.inputs, ["StartTurn Work on.", "StopTurn"]);
        assert.strictEqual(harness.seen.opened, 1);
        assert.strictEqual(harness.seen.open, 0);
        assert.strictEqual(harness.seen.mostOpen, 1);
      }),
  );
});

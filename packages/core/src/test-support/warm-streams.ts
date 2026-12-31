import { assert } from "@effect/vitest";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectToHost } from "../client/connection.ts";
import type { HostClient } from "../client/connection.ts";
import type {
  HarnessAdapter,
  HarnessAnswer,
  HarnessReport,
  ItemReported,
  StreamInput,
  TakingNotAnswered,
  TurnSettings,
  TurnStart,
} from "../harness-contract.ts";
import { startHost } from "../host.ts";
import type { HostModule, HostOptions, RunningHost } from "../host.ts";
import {
  Allow,
  AnswerText,
  BackgroundTask,
  Deny,
  HarnessOption,
  HarnessRequest,
  modelOption,
  OptionValue,
  Permission,
  PermissionAnswer,
  PlanAnswer,
  PlanApproval,
  SessionItemId,
} from "../shapes.ts";
import type { SessionId, TurnEndReason, WholeSession } from "../shapes.ts";

export const access = Redacted.make("the-windows-access-for-this-test");

/** Its Turn runs until it is stopped or a message is sent into it. */
export const worksOn = "Work on.";
/** As `worksOn`, and its own stream reports what the Harness declares as the Turn starts. */
export const declaresAndWorksOn = "Declare and work on.";
/** Its Turn opens a Background Task and ends; the task's subagent then asks, while no Turn runs. */
export const asksInTheBackground = "Ask in the background.";
/** Its Turn asks for a permission, which offers Allow for this Session, and runs on. */
export const asksInItsTurn = "Ask in the Turn.";
/** Its Turn opens a Background Task, which holds the stream, and ends; the task's subagent may ask. */
export const startsATask = "Start a task.";
/** Its Turn's end leaves the stream held. */
export const holdsOn = "Hold on.";
/** Its Turn's end leaves the stream no longer held. */
export const letsGo = "Let go.";
/** Its Turn runs on a held stream; a stop ends it, and then the stream is no longer held. */
export const holdsAndWorksOn = "Hold on and work.";
/** Its Turn runs on; the Harness Adapter takes its inputs only once the gate is open. */
export const worksOnThenReads = "Work on, then read.";
/** The Harness Adapter ends its stream after the Turn's end, as when the Harness stopped. */
export const dies = "Die.";
/** Its Turn is answered; the Harness Adapter then takes no input, and ends at the gate. */
export const stalls = "Stall.";
/** Its Turn is answered; the Harness Adapter then takes its inputs only once the gate is open. */
export const stallsThenReads = "Stall, then read.";
/** Handed by `StartTurn`, the Harness Adapter reports it never read and ends its stream. */
export const neverRead = "Never read.";
/** As `neverRead`, once the gate is open. */
export const neverReadAtTheGate = "Never read, at the gate.";
/** Never read by any stream, also as the message a stream opens with. */
export const neverReadAnywhere = "Never read anywhere.";
/** The Harness Adapter takes it, reports nothing of it, and works on; also as one sent into a Turn. */
export const takenInSilence = "Take it and say nothing.";
/**
 * Its Turn is answered once the gate is open, and nothing is reported before. Sent into a Turn, the
 * Harness Adapter takes no further input before the gate either.
 */
export const takenAtTheGate = "Take it at the gate.";
/**
 * The first stream handed it reads nothing: once the gate is open it reports it never read, with
 * those sent into its Turn but `takenInSilence`, and ends. The next stream answers it.
 */
export const neverReadAtFirst = "Never read at first.";
/**
 * Dropped by a Harness that works on: as the start of a Turn, it is reported never read with a
 * failed end; sent into a Turn, never read once the Turn's completed end is reported.
 */
export const dropped = "Drop it.";
/** Sent into a Turn, it is taken and the Turn fails, and nothing is reported of the message. */
export const failsInSilence = "Fail and say nothing of it.";
/**
 * Handed by `StartTurn`, it is reported never read with a failed end, and the stream then goes on until
 * the test ends it; a stream it opens answers it.
 */
export const breaksAndGoesOn = "Break, and end later.";
/** Never read by any stream, each of which then reports a failed end with `itsWords` and ends. */
export const breaksUnread = "Break before reading.";
export const itsWords = "The Harness broke.";
/**
 * Its Turn presents a plan and runs on; an Approve has the Harness take the answer's Permission
 * Mode and close the plan approved, and the Turn runs on.
 */
export const presentsAPlan = "Present a plan.";
/** As `presentsAPlan`, but an Approve has the Harness take the mode only once the test says so. */
export const presentsAPlanTakenLate = "Present a plan, its mode taken late.";

export const conversation = "the-conversation";

export const ended = (reason: TurnEndReason, message: string | null = null): HarnessReport => ({
  _tag: "TurnEnded",
  reason,
  message,
  stopReason: null,
  usage: null,
});

export const taken = (id: SessionItemId): HarnessReport => ({
  _tag: "MessageTaken",
  id,
  rawId: null,
});

export const notRead = (id: SessionItemId, streamEnds: boolean): HarnessReport => ({
  _tag: "MessageNeverRead",
  id,
  streamEnds,
});

const held = (on: boolean): HarnessReport => ({ _tag: "StreamHeld", held: on });

export const says = (text: string): HarnessReport => ({
  _tag: "ItemReported",
  id: SessionItemId.make(randomUUID()),
  rawId: null,
  subagent: null,
  content: new AnswerText({ text }),
  closing: "completed",
});

const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  taken(message.id),
  says(message.text),
  { _tag: "ResumePositionMoved", conversationId: conversation, position: randomUUID() },
  ended("completed"),
];

const agentCall = SessionItemId.make("2c4e6a8b-1d3f-4a5b-8c7d-9e0f1a2b3c4d");
export const taskId = SessionItemId.make("7d9f1b3c-5e7a-4c2d-8b6f-0a1c3e5f7b9d");
export const requestId = SessionItemId.make("5b0c1e7a-3f4d-4e2a-9c8b-7a6d5e4f3a2b");
export const planRequestId = SessionItemId.make("8e1d3c5b-7a9f-4b2e-9d4c-6f8a0b2c4e6d");
export const turnRequestId = SessionItemId.make("6c2e8a4d-9b1f-4d7c-8e3a-1f5b7d9c0a2e");
export const latePlanRequestId = SessionItemId.make("3a5c7e9b-1d2f-4e6a-8b0c-2d4f6a8c0e1b");

export const planRequest = (answer: PlanAnswer | null, id = planRequestId): HarnessReport => ({
  _tag: "ItemReported",
  id,
  rawId: null,
  subagent: null,
  content: new HarnessRequest({
    request: new PlanApproval({
      plan: "Write the file.",
      toolCall: SessionItemId.make("0f2e4d6c-8b1a-4c3e-a5d7-9e1f3b5c7d9e"),
      answer,
    }),
  }),
  closing: answer === null ? null : "completed",
});

export const backgroundTask = (
  closing: "completed" | "interrupted" | null,
  id = taskId,
): HarnessReport => ({
  _tag: "ItemReported",
  id,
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

const permissionRequest = (
  answer: PermissionAnswer | null,
  id = requestId,
  offersAllowForSession = true,
): ItemReported => ({
  _tag: "ItemReported",
  id,
  rawId: null,
  subagent: id === requestId ? { id: agentCall, parent: null } : null,
  content: new HarnessRequest({
    request: new Permission({
      tool: "Write",
      asked: "a.txt",
      toolCall: SessionItemId.make(randomUUID()),
      sentence: null,
      reason: null,
      blockedPath: null,
      offersAllowForSession,
      answer,
    }),
  }),
  closing: answer === null ? null : "completed",
});

export const givenUpRequest: HarnessReport = {
  ...permissionRequest(null, turnRequestId),
  closing: "interrupted",
};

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
    case declaresAndWorksOn:
      return {
        reports: [taken(message.id), { _tag: "HarnessAnswered", answer: declaresAModel }],
        ends: false,
      };
    case takenInSilence:
      return { reports: [], ends: false };
    case dropped:
      return { reports: [notRead(message.id, false), ended("failed", itsWords)], ends: false };
    case breaksUnread:
      return {
        reports: [notRead(message.id, true), ended("failed", itsWords)],
        ends: true,
      };
    case startsATask:
      return {
        reports: [taken(message.id), backgroundTask(null), held(true), ended("completed")],
        ends: false,
      };
    case asksInTheBackground:
      return {
        reports: [
          taken(message.id),
          backgroundTask(null),
          ended("completed"),
          permissionRequest(null),
        ],
        ends: false,
      };
    case asksInItsTurn:
      return {
        reports: [taken(message.id), permissionRequest(null, turnRequestId)],
        ends: false,
      };
    case presentsAPlan:
      return { reports: [taken(message.id), planRequest(null)], ends: false };
    case presentsAPlanTakenLate:
      return { reports: [taken(message.id), planRequest(null, latePlanRequestId)], ends: false };
    case holdsOn:
      return { reports: [held(true), ...answered(message)], ends: false };
    case letsGo:
      return { reports: [held(false), ...answered(message)], ends: false };
    case holdsAndWorksOn:
      return { reports: [held(true), taken(message.id)], ends: false };
    case dies:
      return { reports: answered(message), ends: true };
    case neverReadAnywhere:
      return { reports: [notRead(message.id, true)], ends: true };
    default:
      return { reports: answered(message), ends: false };
  }
};

const answeredStep = ({
  answer,
  permissionMode,
  request,
}: Extract<StreamInput, { readonly _tag: "AnswerRequest" }>): Step => {
  if (request !== planRequestId && request !== latePlanRequestId) {
    const given = Schema.is(PermissionAnswer)(answer) ? answer : new Allow({});
    return {
      reports: [
        permissionRequest(given, request),
        ...(request === requestId ? [backgroundTask("completed")] : []),
      ],
      ends: false,
    };
  }
  const closed = planRequest(Schema.is(PlanAnswer)(answer) ? answer : null, request);
  const takesNow = answer._tag === "Approve" && request === planRequestId;
  return {
    reports: takesNow
      ? [{ _tag: "PermissionModeTaken", request, permissionMode }, closed]
      : [closed],
    ends: false,
  };
};

/** What the test has the stand-in do by itself, as late as a Harness may; a report is reported. */
type Controlled =
  | HarnessReport
  | "startsATurn"
  | "endsItsTurn"
  | "ends"
  | "takesAskForApproval"
  | "asks"
  | "offersNoAllowForSession"
  | "closesTheTask"
  | "recordsADenial"
  | "givesTheRequestUp"
  | "stopEnds";

const stepControlled = (happened: Controlled): Step => {
  if (typeof happened === "object") {
    return { reports: [happened], ends: false };
  }
  switch (happened) {
    case "asks":
      return { reports: [permissionRequest(null)], ends: false };
    case "offersNoAllowForSession":
      return { reports: [permissionRequest(null, turnRequestId, false)], ends: false };
    case "closesTheTask":
      return { reports: [backgroundTask("completed")], ends: false };
    case "recordsADenial":
      return { reports: [permissionRequest(new Deny({ words: null }))], ends: false };
    case "givesTheRequestUp":
      return { reports: [givenUpRequest], ends: false };
    case "stopEnds":
      return { reports: [ended("interrupted")], ends: false };
    case "startsATurn":
      return { reports: [{ _tag: "TurnStarted", turn: randomUUID(), task: null }], ends: false };
    case "endsItsTurn":
      return { reports: [ended("completed")], ends: false };
    case "ends":
      return { reports: [], ends: true };
    case "takesAskForApproval":
      return {
        reports: [
          {
            _tag: "PermissionModeTaken",
            request: latePlanRequestId,
            permissionMode: "askForApproval",
          },
        ],
        ends: false,
      };
  }
};

const stopStep = (stopHeld: boolean, holding: boolean): Step => ({
  reports: stopHeld ? [] : [ended("interrupted"), ...(holding ? [held(false)] : [])],
  ends: false,
});

const unread = (id: SessionItemId): Step => ({ reports: [notRead(id, true)], ends: true });

const startTurnStep = (message: TurnStart["message"]): Step => {
  switch (message.text) {
    case neverRead:
      return unread(message.id);
    case breaksAndGoesOn:
      return { ...stepOf({ ...message, text: breaksUnread }), ends: false };
    default:
      return stepOf(message);
  }
};

const sentIntoStep = ({ id, text }: TurnStart["message"]): Step => {
  switch (text) {
    case takenInSilence:
      return { reports: [], ends: false };
    case dropped:
      return { reports: [ended("completed"), notRead(id, false)], ends: false };
    case failsInSilence:
      return { reports: [ended("failed", itsWords)], ends: false };
    default:
      return { reports: [taken(id), ended("completed")], ends: false };
  }
};

const nameAnswers = (
  attempt: number,
  as: "written" | "refused" | "notAnswered",
): ReadonlyArray<HarnessReport> => {
  switch (as) {
    case "written":
      return [{ _tag: "NameWritten", attempt, conversationId: conversation }];
    case "refused":
      return [{ _tag: "NameRefused", attempt, message: "No name is taken." }];
    case "notAnswered":
      return [];
  }
};

/**
 * A Harness Adapter whose stream stays open after its Turns, as every one does, and that notes how
 * many streams it opened, began to end and had open at once; with `endingTakes`, a stream's end
 * takes that long, as a process that takes a while to stop. `gate` holds what waits for it.
 */
export const warmAdapterFixture = (
  endingTakes: Duration.Input = Duration.zero,
  takes: (next: TurnSettings) => Effect.Effect<boolean, TakingNotAnswered> = () =>
    Effect.succeed(true),
  titles: Pick<HarnessAdapter, "makeTitle" | "nameConversation" | "namesOnStream"> = {},
) => {
  const seen = {
    opened: 0,
    ending: 0,
    open: 0,
    mostOpen: 0,
    inputs: new Array<string>(),
    sentInto: new Array<string>(),
    emittedReportTags: new Array<string>(),
    asked: new Array<TurnSettings>(),
    startTurns: new Array<Extract<StreamInput, { readonly _tag: "StartTurn" }>>(),
    openingMessageAtEachTaskStop: new Array<SessionItemId>(),
  };
  const starts: Array<TurnStart> = [];
  const startedOnce = new Set<SessionItemId>();
  const isItsFirstStart = ({ id }: TurnStart["message"]) => {
    const isFirst = !startedOnce.has(id);
    startedOnce.add(id);
    return isFirst;
  };
  const gate = Deferred.makeUnsafe<void>();
  const control = Effect.runSync(Queue.unbounded<Controlled>());
  let stopHeld = false;
  let closesNothing = false;
  let takesNoAnswer = false;
  let namesAre: "written" | "refused" | "notAnswered" = "notAnswered";
  const reporting = ({ reports }: Step) =>
    Stream.fromIterable(reports).pipe(
      Stream.tap((report) => Effect.sync(() => seen.emittedReportTags.push(report._tag))),
    );
  const controlled = Stream.fromQueue(control).pipe(Stream.map(stepControlled));
  const sentInto = (message: TurnStart["message"]): Effect.Effect<Step> => {
    seen.sentInto.push(message.text);
    const goesOn = message.text === takenAtTheGate ? Deferred.await(gate) : Effect.void;
    return Effect.as(goesOn, sentIntoStep(message));
  };
  const afterTheStart = (start: TurnStart, input: StreamInput): Effect.Effect<Step> => {
    seen.inputs.push(input._tag === "StartTurn" ? `StartTurn ${input.message.text}` : input._tag);
    if (input._tag === "StartTurn") {
      seen.startTurns.push(input);
    }
    switch (input._tag) {
      case "StartTurn":
        if (input.message.text === neverReadAtTheGate) {
          return Effect.as(Deferred.await(gate), unread(input.message.id));
        }
        return Effect.succeed(startTurnStep(input.message));
      case "SendMessage":
        return sentInto(input.message);
      case "StopTurn":
        return Effect.succeed(stopStep(stopHeld, starts.at(-1)?.message.text === holdsAndWorksOn));
      case "StopTask":
        seen.openingMessageAtEachTaskStop.push(start.message.id);
        return Effect.succeed({ reports: [], ends: false });
      case "AnswerRequest":
        if (takesNoAnswer) {
          return Effect.succeed({ reports: [givenUpRequest], ends: false });
        }
        return Effect.succeed(closesNothing ? { reports: [], ends: false } : answeredStep(input));
      case "NameConversation":
        return Effect.succeed({ reports: nameAnswers(input.attempt, namesAre), ends: false });
    }
  };
  const reportsOf = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => {
    const steps = inputs.pipe(Stream.mapEffect((input) => afterTheStart(start, input)));
    const atTheGate = Stream.fromEffectDrain(Deferred.await(gate));
    const firstStep = Stream.suspend(() => Stream.make(stepOf(start.message)));
    const asSteps = (first: Stream.Stream<Step>) =>
      first.pipe(
        Stream.concat(Stream.merge(steps, controlled)),
        Stream.takeUntil((step) => step.ends),
        Stream.flatMap(reporting),
      );
    if (start.message.text === neverReadAtFirst && isItsFirstStart(start.message)) {
      const unreadIds = [start.message.id];
      const noting = inputs.pipe(
        Stream.tap((input) =>
          Effect.sync(() => {
            seen.inputs.push(input._tag);
            if (input._tag === "SendMessage" && input.message.text !== takenInSilence) {
              unreadIds.push(input.message.id);
            }
          }),
        ),
        Stream.drain,
      );
      const thenUnread = Stream.suspend(() =>
        Stream.fromIterable(unreadIds.map((id) => notRead(id, true))),
      );
      return Stream.merge(noting, Stream.concat(atTheGate, thenUnread), { haltStrategy: "right" });
    }
    switch (start.message.text) {
      case takenAtTheGate:
        return asSteps(Stream.concat(atTheGate, firstStep));
      case worksOnThenReads:
        return Stream.concat(
          Stream.make(taken(start.message.id)),
          Stream.merge(
            controlled.pipe(Stream.flatMap(reporting)),
            Stream.concat(atTheGate, steps.pipe(Stream.flatMap(reporting))),
          ),
        );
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
        return asSteps(firstStep);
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
    holdTheStop: () => {
      stopHeld = true;
    },
    takeAnswersClosingNothing: () => {
      closesNothing = true;
    },
    takeNoAnswer: () => {
      takesNoAnswer = true;
    },
    answerNames: (as: "written" | "refused") => {
      namesAre = as;
    },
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
        ...titles,
      }),
    },
  };
};

export type WarmAdapterFixture = ReturnType<typeof warmAdapterFixture>;

export const throwawayDataFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-warm-test-"))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
);

export const hostAt = (
  fixture: { readonly module: HostModule },
  dataFolder: string,
  migrations?: HostOptions["migrations"],
  port = 0,
) =>
  startHost({
    dataFolder,
    port,
    access,
    modules: [fixture.module],
    ...(migrations === undefined ? null : { migrations }),
  });

export const hostWith = (fixture: { readonly module: HostModule }) =>
  Effect.flatMap(throwawayDataFolder, (dataFolder) => hostAt(fixture, dataFolder));

export const connect = ({ url }: Pick<RunningHost, "url">) =>
  TestClock.withLive(connectToHost({ url, access }));

export const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

export const untilWhole = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (holds(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to stand as waited for.");
});

export const untilEnded = Effect.fnUntraced(function* (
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

export const untilTurns = Effect.fnUntraced(function* (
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

export const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

export const newSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

export const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** Moves the clock `by` at a time until it is `done`, with the Host's work done at each. */
export const untilDoneOnTheClock = Effect.fnUntraced(function* (
  client: HostClient,
  done: () => boolean,
  by: Duration.Input = "100 millis",
) {
  for (let step = 0; !done(); step += 1) {
    if (step === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* TestClock.adjust(by);
    yield* client.DescribeHost();
  }
});

/** The clock up to `millis` after the Host's start, where the Host started at 0. */
export const toMillis = (millis: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => TestClock.adjust(millis - now));

export const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
});

export const isOpen = (client: HostClient, fixture: WarmAdapterFixture) =>
  Effect.map(client.DescribeHost(), () => fixture.seen.open === 1);

export const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason ?? null);

/** A Host closed by the test, or at the test's end, moving the clock while it stops. */
export const hostOfItsOwn = Effect.fnUntraced(function* (
  fixture: { readonly module: HostModule },
  dataFolder?: string,
  migrations?: HostOptions["migrations"],
) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(run));
  const host = yield* (
    dataFolder === undefined ? hostWith(fixture) : hostAt(fixture, dataFolder, migrations)
  ).pipe(Scope.provide(run));
  const client = yield* connect(host);
  return { host, client, run, stopHost: stopHostMovingClock(run) };
});

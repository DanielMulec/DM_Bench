import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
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
  AskedQuestion,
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
  Question,
  QuestionOption,
  SessionItemId,
} from "../shapes.ts";
import type { ItemClosing, TurnEndReason, WholeSession } from "../shapes.ts";
import { text } from "../texts.ts";

export { newSession, send } from "./sessions.ts";
export {
  untilDoneOnTheClock,
  untilEnded,
  untilSeen,
  untilTurns,
  untilWhole,
  wholeOf,
} from "./waits.ts";

export const access = Redacted.make("the-windows-access-for-this-test");

export const worksOn = "Work on.";
export const declaresAndWorksOn = "Declare and work on.";
export const asksInTheBackground = "Ask in the background.";
export const asksAQuestionInATask = "Ask a question in a task.";
export const asksInItsTurn = "Ask in the Turn.";
export const asksAQuestion = "Ask a question.";
export const asksTwoQuestions = "Ask two questions.";
export const asksThreeQuestions = "Ask three questions.";
export const startsATask = "Start a task.";
export const holdsOn = "Hold on.";
export const letsGo = "Let go.";
export const holdsAndWorksOn = "Hold on and work.";
export const worksOnThenReads = "Work on, then read.";
export const dies = "Die.";
export const stalls = "Stall.";
export const stallsThenReads = "Stall, then read.";
export const neverRead = "Never read.";
export const neverReadAtTheGate = "Never read, at the gate.";
export const neverReadAnywhere = "Never read anywhere.";
export const takenInSilence = "Take it and say nothing.";
export const takenAtTheGate = "Take it at the gate.";
export const neverReadAtFirst = "Never read at first.";
export const dropped = "Drop it.";
export const failsInSilence = "Fail and say nothing of it.";
export const breaksAndGoesOn = "Break, and end later.";
export const breaksUnread = "Break before reading.";
export const itsWords = "The Harness broke.";
export const presentsAPlan = "Present a plan.";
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

export const planRequest = (answer: PlanAnswer | null, id = planRequestId): ItemReported => ({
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
  closing: ItemClosing | null,
  id = taskId,
  toolCall = agentCall,
): HarnessReport => ({
  _tag: "ItemReported",
  id,
  rawId: null,
  subagent: null,
  content: new BackgroundTask({
    kind: "subagent",
    title: "Ask later",
    asked: "ask",
    toolCall,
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

export const questionId = SessionItemId.make("1e3a5c7d-9b2f-4d6e-8a0c-4f6b8d0a2c5e");
export const otherQuestionId = SessionItemId.make("9d7b5f3e-1c2a-4b8d-a6e4-7c5a3f1e9b2d");
export const thirdQuestionId = SessionItemId.make("6a0c4e8d-3b5f-4d1a-9e7c-8f2d5b7a1c3e");
export const subagentsQuestionId = SessionItemId.make("4d8f2b6a-7e1c-4a9d-b3f5-2c6e0a8d4b1f");

const optionsOf = (...labels: ReadonlyArray<string>) =>
  labels.map((label) => new QuestionOption({ label, description: "" }));

const askedQuestions = [
  new AskedQuestion({
    text: "Which colour?",
    header: "Colour",
    options: optionsOf("Blue", "Green"),
    multiSelect: false,
  }),
  new AskedQuestion({
    text: "Which files?",
    header: "Files",
    options: optionsOf("a.txt", "b.txt", "c.txt"),
    multiSelect: true,
  }),
] as const;

export const questionRequest = (id: SessionItemId): ItemReported => ({
  _tag: "ItemReported",
  id,
  rawId: null,
  subagent: id === subagentsQuestionId ? { id: agentCall, parent: null } : null,
  content: new HarnessRequest({
    request: new Question({
      questions: id === questionId ? askedQuestions : [askedQuestions[0]],
      toolCall: SessionItemId.make(`${id}-call`),
      answer: null,
    }),
  }),
  closing: null,
});

const givenUp = (request: ItemReported): ItemReported => ({ ...request, closing: "interrupted" });

const givenUpRequest = givenUp(permissionRequest(null, turnRequestId));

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

const lateAnswerWith = (words: string) =>
  [
    text("session.lateAnswer.several"),
    text("session.lateAnswer.pair", { question: askedQuestions[0].text, answer: "Blue" }),
    text("session.lateAnswer.pair", { question: askedQuestions[1].text, answer: words }),
  ].join("\n\n");

const wordsByTheirLateAnswer = new Map(
  [worksOn, asksInItsTurn, startsATask].map((words) => [lateAnswerWith(words), words]),
);

const wordsOf = (message: string): string => wordsByTheirLateAnswer.get(message) ?? message;

interface Asking {
  readonly requests: ReadonlyArray<ItemReported>;
  readonly inATask: boolean;
}

const askingByWords: ReadonlyMap<string, Asking> = new Map([
  [asksAQuestion, { requests: [questionRequest(questionId)], inATask: false }],
  [
    asksTwoQuestions,
    { requests: [questionId, otherQuestionId].map(questionRequest), inATask: false },
  ],
  [
    asksThreeQuestions,
    {
      requests: [questionId, otherQuestionId, thirdQuestionId].map(questionRequest),
      inATask: false,
    },
  ],
  [asksAQuestionInATask, { requests: [questionRequest(subagentsQuestionId)], inATask: true }],
  [asksInItsTurn, { requests: [permissionRequest(null, turnRequestId)], inATask: false }],
  [presentsAPlan, { requests: [planRequest(null)], inATask: false }],
  [presentsAPlanTakenLate, { requests: [planRequest(null, latePlanRequestId)], inATask: false }],
]);

export const requestIdsForMessage = (message: string): ReadonlyArray<SessionItemId> =>
  askingByWords.get(wordsOf(message))?.requests.map(({ id }) => id) ?? [];

const stepOf = (message: TurnStart["message"]): Step => {
  const words = wordsOf(message.text);
  const asking = askingByWords.get(words);
  if (asking !== undefined) {
    const task = asking.inATask ? [backgroundTask(null)] : [];
    return { reports: [taken(message.id), ...task, ...asking.requests], ends: false };
  }
  switch (words) {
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

export const givenUpAtAStop = (
  message: string,
  answered: ReadonlySet<SessionItemId> = new Set(),
): ReadonlyArray<HarnessReport> => {
  const { inATask, requests } = askingByWords.get(wordsOf(message)) ?? {
    inATask: false,
    requests: [],
  };
  return [
    ...requests.filter(({ id }) => !answered.has(id)).map(givenUp),
    ...(inATask ? [backgroundTask("interrupted")] : []),
  ];
};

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
  const answeredRequests = new Set<SessionItemId>();
  const isItsFirstStart = ({ id }: TurnStart["message"]) => {
    const isFirst = !startedOnce.has(id);
    startedOnce.add(id);
    return isFirst;
  };
  const gate = Deferred.makeUnsafe<void>();
  const control = Effect.runSync(Queue.unbounded<Controlled>());
  let toldAtTheStop: ReadonlyArray<HarnessReport> | undefined;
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
  const stopped = (start: TurnStart): Step => ({
    reports: toldAtTheStop ?? [
      ...givenUpAtAStop((seen.startTurns.at(-1) ?? start).message.text, answeredRequests),
      ended("interrupted"),
      ...(starts.at(-1)?.message.text === holdsAndWorksOn ? [held(false)] : []),
    ],
    ends: false,
  });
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
        return Effect.succeed(stopped(start));
      case "StopTask":
        seen.openingMessageAtEachTaskStop.push(start.message.id);
        return Effect.succeed({ reports: [], ends: false });
      case "AnswerRequest":
        answeredRequests.add(input.request);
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
      toldAtTheStop = [];
    },
    tellAtTheStopOnly: (reports: ReadonlyArray<HarnessReport>) => {
      toldAtTheStop = reports;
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

export const handedTo = ({ seen, starts }: WarmAdapterFixture) => [
  ...[...starts, ...seen.startTurns].map(({ message }) => message.text),
  ...seen.sentInto,
];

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

export const toMillis = (millis: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => TestClock.adjust(millis - now));

export const joinMovingClock = Effect.fnUntraced(function* <A, E>(
  fiber: Fiber.Fiber<A, E>,
  by: Duration.Input = "100 millis",
) {
  while (fiber.pollUnsafe() === undefined) {
    yield* TestClock.adjust(by);
  }
  return yield* Fiber.join(fiber);
});

export const stopHostMovingClock = (run: Scope.Closeable) =>
  Effect.flatMap(Effect.forkChild(Scope.close(run, Exit.void)), (stopping) =>
    joinMovingClock(stopping),
  );

export const isOpen = (client: HostClient, fixture: WarmAdapterFixture) =>
  Effect.map(client.DescribeHost(), () => fixture.seen.open === 1);

export const endsOf = (whole: WholeSession) => whole.turns.map((turn) => turn.end?.reason ?? null);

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

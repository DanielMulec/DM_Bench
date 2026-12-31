import { Duration, Effect, Option, Schema } from "effect";
import { spawn } from "node:child_process";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import { ClaudeConversationId } from "../../src/uuid.ts";
import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { cheapestModel, liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { awaitGone, described, isSameProcess, turnProcesses } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import { cheapestModelCheck, streamChecks, textOf, turnProcessChecks } from "./check.ts";
import type { Check } from "./check.ts";

const madeUpWord = "quillofrax";

// A Turn in DM Bench; then, with its process idle or ended, a turn on the same conversation from
// outside; then a Turn in DM Bench that asks for what was said there (#88, #96).
const inDmBench = [
  "Reply with the single word ok.",
  "What is the made-up word I asked you to remember? Reply with that word only.",
];
const outsidePrompt = `Remember the made-up word ${madeUpWord}. Reply with the single word ok.`;

const outsideTurnLimit = Duration.minutes(3);
const endLimit = Duration.seconds(5);

const OutsideAnswer = Schema.Struct({
  session_id: ClaudeConversationId,
  result: Schema.String,
  is_error: Schema.Boolean,
});

const decodeOutsideAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(OutsideAnswer));
const decodeConversationId = Schema.decodeUnknownOption(ClaudeConversationId);

/** What the turn outside DM Bench answered, as `claude -p --output-format json` prints it. */
interface OutsideTurn {
  readonly pid: number | undefined;
  /** Null where `claude` did not end by itself within `outsideTurnLimit`, or did not start. */
  readonly exitCode: number | null;
  readonly answer: typeof OutsideAnswer.Type | undefined;
  readonly stderr: string;
}

const signalGroup = (pid: number | undefined, signal: NodeJS.Signals) => {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    return;
  }
};

const claudeEndedWithItsGroup = (conversationId: string, workingFolder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(
        "claude",
        [
          "-p",
          "--resume",
          conversationId,
          "--model",
          cheapestModel,
          "--output-format",
          "json",
          outsidePrompt,
        ],
        { cwd: workingFolder, detached: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      const printed = { stdout: "", stderr: "" };
      child.stdout.on("data", (chunk: Buffer) => {
        printed.stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        printed.stderr += chunk.toString();
      });
      const ended = new Promise<number | null>((done) => {
        child.once("error", (error) => {
          printed.stderr += String(error);
          done(null);
        });
        child.once("close", done);
      });
      return { pid: child.pid, printed, ended };
    }),
    ({ pid, ended }) =>
      Effect.gen(function* () {
        signalGroup(pid, "SIGTERM");
        yield* Effect.promise(() => ended).pipe(Effect.timeoutOption(endLimit));
        signalGroup(pid, "SIGKILL");
      }),
  );

const turnOutsideOfDmBench = (conversationId: string, workingFolder: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { pid, printed, ended } = yield* claudeEndedWithItsGroup(conversationId, workingFolder);
      const exitCode = yield* Effect.promise(() => ended).pipe(
        Effect.timeoutOption(outsideTurnLimit),
      );
      return {
        pid,
        exitCode: Option.getOrNull(exitCode),
        answer: Option.getOrUndefined(decodeOutsideAnswer(printed.stdout.trim())),
        stderr: printed.stderr.slice(-2000),
      } satisfies OutsideTurn;
    }),
  );

/** Whether the first Turn's Claude Code sits idle during the turn outside, or has ended before it. */
export type FirstProcess = "idle" | "ended";

export interface OutsideTurnRun {
  readonly firstProcess: FirstProcess;
  readonly result: JourneyResult;
  readonly entries: ReadonlyArray<Entry>;
  /** The Turns' Claude Code processes running once the first Turn had ended. */
  readonly afterTheFirst: ReadonlyArray<ProcessIdentity>;
  /** The Turns' Claude Code processes running once the turn outside had ended. */
  readonly afterTheOutside: ReadonlyArray<ProcessIdentity>;
  readonly conversationId: string | null;
  readonly outside: OutsideTurn | undefined;
}

const endFirstProcess = Effect.fnUntraced(function* (running: ReadonlyArray<ProcessIdentity>) {
  const [only, ...others] = running;
  if (only === undefined || others.length > 0) {
    return yield* Effect.die(
      new Error(`Not one Claude Code process ran after the first Turn, but ${running.length}.`),
    );
  }
  process.kill(only.pid, "SIGTERM");
  const left = yield* awaitGone(running);
  if (left.length > 0) {
    return yield* Effect.die(
      new Error(
        `The first Turn's Claude Code process did not end: ${left.map(described).join(", ")}`,
      ),
    );
  }
});

/**
 * Runs `inDmBench` on the Harness behind `sdk` with Project Trust off, and the turn outside
 * between them with the user's `claude`; spends usage.
 */
export const liveOutsideTurn = Effect.fnUntraced(function* (
  sdk: AgentSdk,
  firstProcess: FirstProcess,
) {
  const entries: Array<Entry> = [];
  const afterTheFirst: Array<ProcessIdentity> = [];
  const afterTheOutside: Array<ProcessIdentity> = [];
  const seen: { conversationId: string | null; outside: OutsideTurn | undefined } = {
    conversationId: null,
    outside: undefined,
  };
  const result = yield* liveJourney(recordingThrough(sdk, entries), inDmBench, {
    projectTrust: false,
    permissionMode: "askForApproval",
    betweenTurns: ({ conversationId, workingFolder }) =>
      Effect.gen(function* () {
        afterTheFirst.push(...turnProcesses());
        seen.conversationId = conversationId;
        if (firstProcess === "ended") {
          yield* endFirstProcess(afterTheFirst);
        }
        const checked = decodeConversationId(conversationId);
        if (Option.isSome(checked)) {
          seen.outside = yield* turnOutsideOfDmBench(checked.value, workingFolder);
        }
        afterTheOutside.push(...turnProcesses());
      }),
  });
  return {
    firstProcess,
    result,
    entries,
    afterTheFirst,
    afterTheOutside,
    ...seen,
  } satisfies OutsideTurnRun;
});

export const outsideTurnHeading = {
  idle: "A Turn in DM Bench, then a turn outside it with `claude --resume` while the process sat idle, then a Turn that asks for what was said outside:",
  ended:
    "The same with the first Turn's process ended before the turn outside, as after the idle time or a restart:",
} as const satisfies Record<FirstProcess, string>;

const firstProcessCheck = ({
  afterTheFirst: [first, ...othersFirst],
  afterTheOutside: [after, ...othersAfter],
  firstProcess,
}: OutsideTurnRun): Check => {
  const oneRanFirst = first !== undefined && othersFirst.length === 0;
  return firstProcess === "idle"
    ? [
        "the first Turn's process still ran, idle, after the turn outside",
        oneRanFirst &&
          after !== undefined &&
          othersAfter.length === 0 &&
          isSameProcess(after, first),
      ]
    : [
        "the first Turn's process had ended, and none ran after the turn outside",
        oneRanFirst && after === undefined,
      ];
};

export const outsideTurnChecks = (run: OutsideTurnRun): ReadonlyArray<Check> => {
  const { items, turns } = heldOf(run.result.updates);
  const ordered = [...turns.values()];
  const queries = run.entries.flatMap((entry) => ("query" in entry ? [entry.query] : []));
  const lastAnswer = [...items.values()]
    .flatMap((item) =>
      item.turnId === ordered[1]?.id && item.content._tag === "AnswerText" ? [textOf(item)] : [],
    )
    .join("\n");
  const messages = [...items.values()].flatMap((item) =>
    item.content._tag === "UserMessage" ? [item.content.text] : [],
  );
  return [
    ...streamChecks(run.result),
    cheapestModelCheck(run.result),
    [
      "the two Turns ended as completed",
      ordered.length === 2 && ordered.every((turn) => turn.end?.reason === "completed"),
    ],
    [
      "the turn outside DM Bench ran on the same conversation and answered",
      run.conversationId !== null &&
        run.outside?.exitCode === 0 &&
        run.outside.answer?.is_error === false &&
        run.outside.answer.session_id === run.conversationId,
    ],
    firstProcessCheck(run),
    [
      "the second Turn ran on a new query that resumed the conversation with no place named",
      queries.length === 2 &&
        queries[1]?.resume === run.conversationId &&
        queries[1].resumeSessionAt === null,
    ],
    [
      `the answer to the second message names the made-up word ${madeUpWord}`,
      lastAnswer.toLowerCase().includes(madeUpWord),
    ],
    [
      "the Session Record holds nothing of what was said outside: its messages are the two sent in DM Bench",
      JSON.stringify(messages) === JSON.stringify(inDmBench),
    ],
    [
      "every Turn ran on one Harness Conversation",
      new Set(ordered.map((turn) => turn.conversation.conversationId)).size === 1,
    ],
    ...turnProcessChecks(run.afterTheFirst, run.result, "another"),
  ];
};

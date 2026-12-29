import { Data, Effect, Option, Schema } from "effect";
import { spawn } from "node:child_process";

import type { AgentSdk } from "../../src/host.ts";
import { recordingThrough } from "../../src/recordings.ts";
import type { Entry } from "../../src/recordings.ts";
import { heldOf } from "../held.ts";
import { cheapestModel, liveJourney } from "../journey.ts";
import type { JourneyResult } from "../journey-types.ts";
import { turnProcesses } from "../processes.ts";
import { streamChecks, textOf, turnProcessChecks } from "./check.ts";
import type { Check } from "./check.ts";

const madeUpWord = "quillofrax";

// A Turn in DM Bench; then, with its process idle, a turn on the same conversation from outside;
// then a Turn in DM Bench that asks for what was said there (#96).
const inDmBench = [
  "Reply with the single word ok.",
  "What is the made-up word I asked you to remember? Reply with that word only.",
];
const outsidePrompt = `Remember the made-up word ${madeUpWord}. Reply with the single word ok.`;

const outsideTurnLimitMillis = 180_000;

class OutsideTurnFailed extends Data.TaggedError("OutsideTurnFailed")<{
  readonly message: string;
}> {}

const OutsideAnswer = Schema.Struct({
  session_id: Schema.String,
  result: Schema.String,
  is_error: Schema.Boolean,
});

const decodeOutsideAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(OutsideAnswer));

/** What the turn outside DM Bench answered, as `claude -p --output-format json` prints it. */
export interface OutsideTurn {
  readonly pid: number | undefined;
  readonly exitCode: number | null;
  readonly answer: typeof OutsideAnswer.Type | undefined;
  readonly stderr: string;
}

const turnOutsideOfDmBench = (conversationId: string, workingFolder: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<OutsideTurn>((done, failed) => {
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
          {
            cwd: workingFolder,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: outsideTurnLimitMillis,
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on("error", failed);
        child.on("close", (exitCode) => {
          done({
            pid: child.pid,
            exitCode,
            answer: Option.getOrUndefined(decodeOutsideAnswer(stdout.trim())),
            stderr: stderr.slice(-2000),
          });
        });
      }),
    catch: (cause) => new OutsideTurnFailed({ message: String(cause) }),
  });

/** What the live check of #96 saw: the journey, its queries, the Turns' processes and the outside turn. */
export interface OutsideTurnRun {
  readonly result: JourneyResult;
  readonly entries: ReadonlyArray<Entry>;
  /** The Turns' Claude Code processes running once the first Turn had ended. */
  readonly afterTheFirst: ReadonlyArray<string>;
  /** The Turns' Claude Code processes running once the turn outside had ended. */
  readonly afterTheOutside: ReadonlyArray<string>;
  readonly conversationId: string | null;
  readonly outside: OutsideTurn | undefined;
}

/**
 * Runs `inDmBench` on the Harness behind `sdk` with Project Trust off, and the turn outside
 * between them with the user's `claude`; spends usage.
 */
export const liveOutsideTurn = Effect.fnUntraced(function* (sdk: AgentSdk) {
  const entries: Array<Entry> = [];
  const afterTheFirst: Array<string> = [];
  const afterTheOutside: Array<string> = [];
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
        if (conversationId !== null) {
          seen.outside = yield* turnOutsideOfDmBench(conversationId, workingFolder).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                pid: undefined,
                exitCode: null,
                answer: undefined,
                stderr: error.message,
              }),
            ),
          );
        }
        afterTheOutside.push(...turnProcesses());
      }),
  });
  return { result, entries, afterTheFirst, afterTheOutside, ...seen } satisfies OutsideTurnRun;
});

export const outsideTurnHeading =
  "A Turn in DM Bench, then a turn outside it with `claude --resume` while the process sat idle, then a Turn that asks for what was said outside:";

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
    [
      "the first Turn's process still ran, idle, after the turn outside",
      run.afterTheFirst.length === 1 &&
        run.afterTheOutside.length === 1 &&
        run.afterTheOutside[0] === run.afterTheFirst[0],
    ],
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

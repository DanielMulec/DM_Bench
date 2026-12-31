import { Console, Duration, Effect } from "effect";
import { readdirSync } from "node:fs";

import { afterTheKill, processGrace } from "../../src/agent-sdk.ts";
import { stopLimit } from "../../src/host.ts";
import type { AgentSdk } from "../../src/host.ts";
import { heldOf } from "../held.ts";
import { liveJourney } from "../journey.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import {
  claudeProcesses,
  described,
  goneLookedForEvery,
  isClaudeCodeItself,
  isSameProcess,
} from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import { cheapestModelCheck, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

const lateFile = "late.txt";

// A command in the background that writes a file after 40 seconds, and a long answer the user
// stops while it runs; then a next message (#95).
const turnStopMessages = [
  `Use the Bash tool once, with run_in_background set to true, to run the command sleep 40 && echo late > ${lateFile}. Do not wait for it. Then write the numbers from one to three hundred as digits, all on one line, separated by single spaces, and nothing else.`,
  "Reply with the single word next.",
];

const quietWaitAfterTheStop = Duration.seconds(45);

const killedByTheLatest = [processGrace, afterTheKill, goneLookedForEvery].reduce(
  (sum, part) => Duration.sum(sum, part),
  stopLimit,
);

/** What the journey saw `quietWaitAfterTheStop` after the stopped Turn's processes were gone. */
interface AfterTheStop {
  readonly inWorkingFolder: ReadonlyArray<string>;
  readonly claudeRunning: ReadonlyArray<ProcessIdentity>;
}

/** The journey's result, with what it saw after the quiet wait; undefined if it never got there. */
export interface TurnStopRun {
  readonly result: JourneyResult;
  readonly afterTheStop: AfterTheStop | undefined;
}

/** Runs the journey of a Turn stopped while its command runs in the background, then a message. */
export const liveTurnStop = Effect.fnUntraced(function* (sdk: AgentSdk) {
  let afterTheStop: AfterTheStop | undefined;
  const options: JourneyOptions = {
    projectTrust: false,
    permissionMode: "fullAccess",
    stopFirstTurn: true,
    betweenTurns: ({ workingFolder }) =>
      Effect.andThen(
        Effect.sleep(quietWaitAfterTheStop),
        Effect.sync(() => {
          afterTheStop = {
            inWorkingFolder: readdirSync(workingFolder),
            claudeRunning: claudeProcesses(),
          };
        }),
      ),
  };
  const result = yield* Effect.scoped(liveJourney(sdk, turnStopMessages, options));
  return { result, afterTheStop } satisfies TurnStopRun;
});

/** Logs what the journey saw of the processes and the Working Folder. */
export const logTurnStop = Effect.fnUntraced(function* ({ result, afterTheStop }: TurnStopRun) {
  yield* Console.log(`Running when stopped: ${JSON.stringify(result.runningWhenStopped)}`);
  yield* Console.log(
    `The command when stopped: ${result.runningWhenStopped.filter(isTheSleepProcessItself).map(described).join(", ")}`,
  );
  yield* Console.log(`Gone after the stop, in milliseconds: ${result.goneAfterTheStopMillis}`);
  yield* Console.log(
    `Left after the stopped Turn ended: ${JSON.stringify(result.leftAfterTurnStop)}`,
  );
  yield* Console.log(`After the quiet wait: ${JSON.stringify(afterTheStop)}`);
  yield* Console.log(`In the Working Folder at the end: ${JSON.stringify(result.inWorkingFolder)}`);
});

export const turnStopHeading =
  "A Turn stopped while its command runs in the background, then a next message:";

const isTheSleepProcessItself = ({ command }: ProcessIdentity) => command === "sleep 40";

const goneInTime = (result: JourneyResult, command: ProcessIdentity | undefined) =>
  command !== undefined &&
  !result.leftAfterTurnStop.some((left) => isSameProcess(left, command)) &&
  result.goneAfterTheStopMillis !== null &&
  result.goneAfterTheStopMillis <= Duration.toMillis(killedByTheLatest);

export const turnStopChecks = ({
  result,
  afterTheStop: seen,
}: TurnStopRun): ReadonlyArray<Check> => {
  const command = result.runningWhenStopped.find(isTheSleepProcessItself);
  const { items, turns } = heldOf(result.updates);
  const [stopped, next] = [...turns.values()];
  const task = [...items.values()].find((item) => item.content._tag === "BackgroundTask");
  const nextAnswer = [...items.values()]
    .flatMap((item) =>
      item.turnId === next?.id && item.content._tag === "AnswerText" ? [textOf(item)] : [],
    )
    .join("\n");
  return [
    ...streamChecks(result),
    cheapestModelCheck(result),
    [
      "Claude Code ran the command in the background when the user stopped the Turn",
      result.runningWhenStopped.some(isClaudeCodeItself) && command !== undefined,
    ],
    [
      "the stopped Turn ended as interrupted, and the command's Background Task closed as interrupted",
      stopped?.end?.reason === "interrupted" &&
        task?.turnId === stopped.id &&
        task.content._tag === "BackgroundTask" &&
        task.content.kind === "command" &&
        task.closing === "interrupted",
    ],
    [
      "the Session's row no longer said working once the stopped Turn and its task had ended",
      result.rowsTold.some((row) => row.turnEnd?.turn === stopped?.id && row.state === "idle"),
    ],
    [
      `nothing of the Claude Code that ran the stopped Turn, its sleep 40 process among it, was left ${Duration.toSeconds(killedByTheLatest)} seconds after the stop`,
      goneInTime(result, command),
    ],
    [
      `no Claude Code process ran ${Duration.toSeconds(quietWaitAfterTheStop)} seconds after those of the stopped Turn were gone`,
      seen !== undefined && seen.claudeRunning.length === 0,
    ],
    [
      `the command never wrote ${lateFile}: not ${Duration.toSeconds(quietWaitAfterTheStop)} seconds after the stopped Turn's processes were gone, nor once the Host had stopped`,
      seen !== undefined &&
        !seen.inWorkingFolder.includes(lateFile) &&
        !result.inWorkingFolder.includes(lateFile),
    ],
    [
      "the next message was answered on a new process, on the same Harness Conversation",
      next?.end?.reason === "completed" &&
        typeof stopped?.conversation.conversationId === "string" &&
        next.conversation.conversationId === stopped.conversation.conversationId &&
        nextAnswer.toLowerCase().includes("next"),
    ],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

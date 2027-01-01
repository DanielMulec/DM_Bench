/**
 * The live check against the real Claude Code (#38): run by hand on a Mac where Claude Code is
 * signed in, and in no hook, not in `pnpm check` and not in CI.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Duration, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { recordingThrough } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { liveContinuations } from "./continuation-journey.ts";
import { cutChecks, liveCutJourney } from "./cut-journey.ts";
import type { CutJourneyOptions } from "./cut-journey.ts";
import {
  cheapestModel,
  liveJourney,
  tellWhatToRemove,
  watchPlans,
  watchTaskLists,
} from "./journey.ts";
import type { JourneyOptions } from "./journey-types.ts";
import {
  allowForSessionChecks,
  allowForSessionHeading,
  liveAllowForSession,
} from "./live-checks/allow-for-session.ts";
import { backgroundChecks, backgroundCommand } from "./live-checks/background.ts";
import {
  liveTwoMessages,
  twoMessagesChecks,
  twoMessagesHeading,
} from "./live-checks/hand-overs.ts";
import {
  backgroundSubagent,
  backgroundSubagentChecks,
  backgroundSubagentOptions,
  workflowRun,
  workflowRunChecks,
  workflowRunOptions,
  workflowRunSeen,
} from "./live-checks/background-subagents.ts";
import { processChecks } from "./live-checks/check.ts";
import {
  describeTheImage,
  imageChecks,
  imageIntoTurnChecks,
  imageIntoTurnOptions,
  imageOptions,
  runTheCommand,
} from "./live-checks/images.ts";
import {
  allowedWrite,
  allowingChecks,
  askedUnderFullAccessChecks,
  planChecks,
  unaskedChecks,
} from "./live-checks/requests.ts";
import {
  codeWords,
  deleteChecks,
  rememberingIn,
  sessionsAtOnceChecks,
} from "./live-checks/sessions.ts";
import { renameChecks, renameOptions, renames } from "./live-checks/renames.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { pickChecks, picks } from "./live-checks/settings.ts";
import { liveModeChange, modeChangeChecks, modeChangeHeading } from "./live-checks/mode-change.ts";
import {
  liveModelChange,
  modelChange,
  modelChangeHeading,
  modelChecks,
  thinkingLevelChecks,
} from "./live-checks/model-change.ts";
import {
  liveOutsideTurn,
  outsideTurnChecks,
  outsideTurnHeading,
} from "./live-checks/outside-turn.ts";
import { continuationChecks, continuationHeading } from "./live-checks/continuation.ts";
import { queueAfterAKillChecks, queueAfterAKillHeading } from "./live-checks/queue-after-a-kill.ts";
import { sentAgainChecks, sentAgainHeading } from "./live-checks/sent-again.ts";
import { described } from "./processes.ts";
import { liveQueueAfterAKill } from "./queue-after-a-kill-journey.ts";
import { liveSentAgain } from "./sent-again-journey.ts";
import { warmChecks } from "./live-checks/warm.ts";
import { liveWarmJourney } from "./warm-journey.ts";
import {
  ownCommandOptions,
  ownCommandSent,
  slashCommandChecks,
} from "./live-checks/slash-commands.ts";
import { skillAddedChecks, skillAddedHeading } from "./live-checks/skill-added.ts";
import { taskStopChecks, taskStopOptions, taskStops } from "./live-checks/task-stops.ts";
import {
  liveTurnStop,
  logTurnStop,
  turnStopChecks,
  turnStopHeading,
} from "./live-checks/turn-stop.ts";
import { liveSnapshotJourney, snapshotChecks } from "./live-checks/snapshots.ts";
import { conversationsOf, liveTodoJourney, todoListChecks } from "./live-checks/todo-list.ts";
import {
  afterTheRename,
  conversationNameChecks,
  renamedBetween,
  titleChecks,
  titleCost,
  titledTask,
} from "./live-checks/titles.ts";
import type { ListedNames } from "./live-checks/titles.ts";
import {
  intoRunningTurn,
  longTask,
  sentIntoChecks,
  stoppedTask,
  stoppedTurnChecks,
  stoppingChecks,
  thinkingChecks,
} from "./live-checks/turns.ts";
import { liveSessionsAtOnce } from "./sessions-at-once.ts";
import { liveSkillAdded } from "./skill-added-journey.ts";

const writeJourney = (options: JourneyOptions) =>
  Effect.scoped(liveJourney(agentSdk, allowedWrite, options));

const cuts: ReadonlyArray<CutJourneyOptions> = [
  { when: "early", how: "stop" },
  { when: "streaming", how: "stop" },
  { when: "early", how: "kill" },
  { when: "streaming", how: "kill" },
];

const program = Effect.gen(function* () {
  yield* Console.log(`Live check against the real Claude Code on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  yield* Effect.addFinalizer(() => tellWhatToRemove({ plans: plansWritten(), taskLists: [] }));
  const twoMessages = yield* liveTwoMessages(agentSdk);
  const warm = yield* Effect.scoped(liveWarmJourney(agentSdk, Duration.minutes(3)));
  const sentAgain = yield* Effect.scoped(liveSentAgain(agentSdk));
  const queued = yield* Effect.scoped(liveQueueAfterAKill(agentSdk));
  const continued = yield* liveContinuations(agentSdk);
  const wentOnOutside = yield* Effect.scoped(liveOutsideTurn(agentSdk, "idle"));
  const wentOnOutsideOnceEnded = yield* Effect.scoped(liveOutsideTurn(agentSdk, "ended"));
  const titleEntries: Array<Entry> = [];
  const listed: ListedNames = {};
  const titled = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, titleEntries), [titledTask, afterTheRename], {
      betweenTurns: renamedBetween(listed),
      projectTrust: false,
    }),
  );
  const stopped = yield* Effect.scoped(
    liveJourney(agentSdk, longTask, { cutLastTurn: "stopHost" }),
  );
  const stoppedTurn = yield* Effect.scoped(
    liveJourney(agentSdk, stoppedTask, { stopFirstTurn: true }),
  );
  const allowed = yield* Effect.scoped(
    liveJourney(agentSdk, allowedWrite, {
      permissionMode: "askForApproval",
      replies: ["allow"],
    }),
  );
  const allowedForSession = yield* Effect.scoped(liveAllowForSession(agentSdk));
  const acceptEdits = yield* writeJourney({ permissionMode: "acceptEdits" });
  const fullAccess = yield* writeJourney({ permissionMode: "fullAccess" });
  const askedUnderFullAccess = yield* writeJourney({
    permissionMode: "fullAccess",
    askRules: ["Write"],
    replies: ["allow"],
  });
  const sentInto = yield* Effect.scoped(
    liveJourney(agentSdk, [intoRunningTurn.task], {
      permissionMode: "fullAccess",
      sendWhileRunning: { text: intoRunningTurn.further, when: "toolRuns" },
    }),
  );
  const background = yield* Effect.scoped(
    liveJourney(agentSdk, backgroundCommand, {
      permissionMode: "fullAccess",
      awaitBackground: true,
    }),
  );
  const subagent = yield* Effect.scoped(
    liveJourney(agentSdk, backgroundSubagent, backgroundSubagentOptions),
  );
  const workflow = yield* Effect.scoped(liveJourney(agentSdk, workflowRun, workflowRunOptions));
  const modeChanged = yield* Effect.scoped(liveModeChange(agentSdk));
  const stopEntries: Array<Entry> = [];
  const stoppedTasks = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, stopEntries), taskStops, taskStopOptions),
  );
  const stoppedWithTask = yield* liveTurnStop(agentSdk);
  const atOnce = yield* Effect.scoped(liveSessionsAtOnce(agentSdk, codeWords.map(rememberingIn)));
  const deleted = yield* Effect.scoped(liveJourney(agentSdk, longTask, { cutLastTurn: "delete" }));
  const cutTurns = yield* Effect.forEach(cuts, (cut) =>
    Effect.map(Effect.scoped(liveCutJourney(agentSdk, cut)), (result) => ({ cut, result })),
  );
  const thought = yield* Effect.scoped(
    liveJourney(agentSdk, [
      "Think it through step by step: what is 17 times 23? Reply with the number only.",
    ]),
  );
  const snapshotted = yield* Effect.scoped(liveSnapshotJourney(agentSdk));
  const ownCommand = yield* Effect.scoped(liveJourney(agentSdk, ownCommandSent, ownCommandOptions));
  const skillAdded = yield* Effect.scoped(liveSkillAdded(agentSdk));
  const imaged = yield* Effect.scoped(liveJourney(agentSdk, describeTheImage, imageOptions));
  const renamed = yield* Effect.scoped(liveJourney(agentSdk, renames, renameOptions));
  const imagedIntoTurn = yield* Effect.scoped(
    liveJourney(agentSdk, runTheCommand, imageIntoTurnOptions),
  );
  const taskListsWritten = watchTaskLists();
  const todosSwitchedOn = yield* Effect.scoped(liveTodoJourney(agentSdk, true));
  const todosWithoutTheSwitch = yield* Effect.scoped(liveTodoJourney(agentSdk, false));
  const taskListsLeft = taskListsWritten(conversationsOf([todosSwitchedOn, todosWithoutTheSwitch]));
  const planned = yield* writeJourney({
    permissionMode: "fullAccess",
    plan: true,
    replies: ["approve"],
  });
  const picked = yield* Effect.scoped(
    liveJourney(agentSdk, ["Reply with the single word ok."], { picks }),
  );
  const modelChanged = yield* Effect.scoped(liveModelChange(agentSdk, modelChange.model));
  const levelChanged = yield* Effect.scoped(liveModelChange(agentSdk, modelChange.thinkingLevel));
  const results = [
    ...(yield* report(twoMessagesHeading, twoMessagesChecks(twoMessages))),
    ...(yield* report(
      "Claude Code's process between the Turns of a Session, idle for three minutes, then ended from outside:",
      warmChecks(warm),
    )),
    ...(yield* report(sentAgainHeading, sentAgainChecks(sentAgain))),
    ...(yield* report(queueAfterAKillHeading, queueAfterAKillChecks(queued))),
    ...(yield* Effect.forEach(continued, (seen) =>
      report(continuationHeading[seen.how], continuationChecks(seen)),
    )).flat(),
    ...(yield* report(outsideTurnHeading.idle, outsideTurnChecks(wentOnOutside))),
    ...(yield* report(outsideTurnHeading.ended, outsideTurnChecks(wentOnOutsideOnceEnded))),
    ...(yield* report("The Host stopped in the middle of a Turn:", stoppingChecks(stopped))),
    ...(yield* report("A Turn the user stopped:", stoppedTurnChecks(stoppedTurn))),
    ...(yield* report(
      'A tool call Claude Code asks about under "Ask for approval":',
      allowingChecks(allowed),
    )),
    ...(yield* report(allowForSessionHeading, allowForSessionChecks(allowedForSession))),
    ...(yield* report('The same tool call under "Accept edits":', unaskedChecks(acceptEdits))),
    ...(yield* report("The same tool call under Full access:", unaskedChecks(fullAccess))),
    ...(yield* report(
      "Under Full access, with a rule of Claude Code's own that asks about Write:",
      askedUnderFullAccessChecks(askedUnderFullAccess),
    )),
    ...(yield* report(
      "The same tool call under Plan, on Full access, with the plan approved:",
      planChecks(planned),
    )),
    ...(yield* report("A Turn on a picked Model and thinking level:", pickChecks(picked))),
    ...(yield* report(modelChangeHeading.model, modelChecks(modelChanged))),
    ...(yield* report(modelChangeHeading.thinkingLevel, thinkingLevelChecks(levelChanged))),
    ...(yield* report("A message sent into a running Turn:", sentIntoChecks(sentInto))),
    ...(yield* report(
      "A command in the background that outlives its Turn, and the Turn its end starts:",
      backgroundChecks(background),
    )),
    ...(yield* report(
      "A subagent in the background that outlives its Turn, asks while no Turn runs, and reports back:",
      backgroundSubagentChecks(subagent),
    )),
    ...(yield* report(
      "A workflow run through the Agent SDK's Workflow tool:",
      workflowRunChecks(workflow),
    )),
    ...(yield* report(
      "Two commands in the background stopped one by one, with a file written on the same process while they ran:",
      taskStopChecks(stoppedTasks, stopEntries),
    )),
    ...(yield* report(turnStopHeading, turnStopChecks(stoppedWithTask))),
    ...(yield* report(modeChangeHeading, modeChangeChecks(modeChanged))),
    ...(yield* report(
      "Turns in two Sessions of one Project at once:",
      sessionsAtOnceChecks(atOnce),
    )),
    ...(yield* report("A title for a Session's first message:", [
      ...titleChecks(titled, titleEntries),
      ...processChecks(titled),
    ])),
    ...(yield* report(
      "The title in Claude Code's own conversation:",
      conversationNameChecks(titled, titleEntries, listed),
    )),
    ...(yield* report("A Session deleted while its answer streams:", deleteChecks(deleted))),
    ...(yield* Effect.forEach(cutTurns, ({ cut, result }) =>
      report(
        `A Turn cut ${cut.when === "early" ? "once Claude Code took its message" : "while its answer streams"} by ${cut.how === "stop" ? "the Host's stop" : "killing the Host's process"}, then a next message:`,
        cutChecks(result),
      ),
    )).flat(),
    ...(yield* report("A sum Claude Code thinks about:", thinkingChecks(thought))),
    ...(yield* report(
      "A Turn whose shell command writes a file in a Git repository:",
      snapshotChecks(snapshotted),
    )),
    ...(yield* report("A message with an image of a red circle:", imageChecks(imaged))),
    ...(yield* report(
      "The image of a red circle sent into a running Turn while its tool call runs:",
      imageIntoTurnChecks(imagedIntoTurn),
    )),
    ...(yield* report(
      "The Slash Commands of a folder with a command of its own, and that command sent:",
      slashCommandChecks(ownCommand),
    )),
    ...(yield* report(skillAddedHeading, skillAddedChecks(skillAdded))),
    ...(yield* report(
      "Claude Code's /rename with a name and without one:",
      yield* renameChecks(renamed),
    )),
    ...(yield* report(
      "A todo list, with the Host's own environment switching Claude Code's todo tools on:",
      todoListChecks(todosSwitchedOn),
    )),
    ...(yield* report(
      "The same task with the Host's environment as it is, which DM Bench adds no switch to:",
      todoListChecks(todosWithoutTheSwitch),
    )),
  ];
  yield* titleCost(titled, titleEntries);
  yield* Console.log(`What the workflow run did: ${JSON.stringify(workflowRunSeen(workflow))}`);
  yield* logTurnStop(stoppedWithTask);
  yield* tellWhatToRemove({ plans: [], taskLists: taskListsLeft });
  for (const left of stoppedTurn.leftAfterTurnStop) {
    yield* Console.log(`Left after the stopped Turn ended: ${described(left)}`);
  }
  for (const left of [
    ...twoMessages.result.leftAfterStop,
    ...warm.leftAfterStop,
    ...queued.leftAtTheEnd,
    ...wentOnOutside.result.leftAfterStop,
    ...wentOnOutsideOnceEnded.result.leftAfterStop,
    ...stopped.leftAfterStop,
    ...stoppedTurn.leftAfterStop,
    ...allowed.leftAfterStop,
    ...allowedForSession.result.leftAfterStop,
    ...acceptEdits.leftAfterStop,
    ...fullAccess.leftAfterStop,
    ...askedUnderFullAccess.leftAfterStop,
    ...planned.leftAfterStop,
    ...picked.leftAfterStop,
    ...modelChanged.result.leftAfterStop,
    ...levelChanged.result.leftAfterStop,
    ...sentInto.leftAfterStop,
    ...background.leftAfterStop,
    ...subagent.leftAfterStop,
    ...workflow.leftAfterStop,
    ...stoppedTasks.leftAfterStop,
    ...stoppedWithTask.result.leftAfterStop,
    ...modeChanged.result.leftAfterStop,
    ...atOnce.leftAfterStop,
    ...titled.leftAfterStop,
    ...deleted.leftAfterStop,
    ...cutTurns.flatMap(({ result }) => result.leftAtTheEnd),
    ...thought.leftAfterStop,
    ...ownCommand.leftAfterStop,
    ...skillAdded.leftAfterTheAsking,
    ...skillAdded.leftAfterStop,
    ...imaged.leftAfterStop,
    ...renamed.leftAfterStop,
    ...imagedIntoTurn.leftAfterStop,
    ...todosSwitchedOn.leftAfterStop,
    ...todosWithoutTheSwitch.leftAfterStop,
  ]) {
    yield* Console.log(`Left after the Host stopped: ${described(left)}`);
  }
  yield* passedOrFailed(results);
}).pipe(Effect.scoped);

NodeRuntime.runMain(program);

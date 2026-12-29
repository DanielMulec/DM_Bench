import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, DateTime, Duration, Effect, Schema } from "effect";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { argv } from "node:process";
import { parseArgs } from "node:util";

import { PermissionMode } from "@dm-bench/core/shapes";

import { agentSdk } from "../src/host.ts";
import { picksOf } from "../src/options.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import {
  cheapestModel,
  foldersOwnCommand,
  liveJourney,
  tellWhatToRemove,
  watchPlans,
  watchTaskLists,
} from "./journey.ts";
import { titlesOf } from "./journey-steps.ts";
import type { JourneyOptions, RequestReply } from "./journey-types.ts";

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const usage =
  "Run it as: node scripts/record.ts <name> [--mode askForApproval|acceptEdits|approveForMe|fullAccess] [--without-project-trust] [--plan] [--model <model>] [--thinking <level>] [--ask <rule>]… [--own-command] [--stop-first-turn] [--stop-last-turn] [--mode-after-first askForApproval|acceptEdits|approveForMe|fullAccess] [--stop-tasks] [--stop-each-task] [--lose-conversation] [--answer allow|allow-for-session|deny|approve|keep-planning|pick|stop|stop-task]… [--words <words>] [--answer-after <seconds>] [--send-while-running <message> [--when tool|answer] [--then-stop] [--image-while-running <file>]…] [--await-title] [--await-background] [--image <file>]… <message> [<message>…]";

const repliesByAnswerName = {
  allow: "allow",
  "allow-for-session": "allowForSession",
  deny: "deny",
  approve: "approve",
  "keep-planning": "keepPlanning",
  pick: "pick",
  stop: "stop",
  "stop-task": "stopTask",
} as const satisfies Record<string, RequestReply>;

const Reply = Schema.Literals([
  "allow",
  "allow-for-session",
  "deny",
  "approve",
  "keep-planning",
  "pick",
  "stop",
  "stop-task",
]);

const answersThatTakeWords: ReadonlySet<string> = new Set(["deny", "keep-planning", "pick"]);

const RecordArguments = Schema.Struct({
  name: Schema.String.check(
    Schema.makeFilter(
      (name: string) =>
        /^[a-z0-9-]+$/u.test(name) || "a recording's name has lowercase letters, digits and -",
    ),
  ),
  messages: Schema.NonEmptyArray(Schema.String),
  permissionMode: Schema.optional(PermissionMode),
  withoutProjectTrust: Schema.Boolean,
  plan: Schema.Boolean,
  model: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  askRules: Schema.Array(Schema.String),
  ownCommand: Schema.Boolean,
  stopFirstTurn: Schema.Boolean,
  stopLastTurn: Schema.Boolean,
  modeAfterFirst: Schema.optional(PermissionMode),
  stopTasks: Schema.Boolean,
  stopEachTask: Schema.Boolean,
  loseConversation: Schema.Boolean,
  answers: Schema.Array(Reply),
  words: Schema.optional(Schema.String),
  answerAfter: Schema.optional(Schema.FiniteFromString.check(Schema.isGreaterThan(0))),
  sendWhileRunning: Schema.optional(Schema.String),
  when: Schema.optional(Schema.Literals(["tool", "answer"])),
  thenStop: Schema.Boolean,
  imagesWhileRunning: Schema.Array(Schema.String),
  awaitTitle: Schema.Boolean,
  awaitBackground: Schema.Boolean,
  images: Schema.Array(Schema.String),
}).check(
  Schema.makeFilter(
    ({ imagesWhileRunning, sendWhileRunning, thenStop, when }) =>
      sendWhileRunning !== undefined ||
      (when === undefined && !thenStop && imagesWhileRunning.length === 0) ||
      "--when, --then-stop and --image-while-running go with --send-while-running",
  ),
  Schema.makeFilter(
    ({ stopEachTask, stopTasks }) =>
      !(stopTasks && stopEachTask) ||
      "--stop-tasks and --stop-each-task stop the tasks each its own way; give one",
  ),
  Schema.makeFilter(
    ({ answerAfter, answers, loseConversation, messages, modeAfterFirst, words }) => {
      if (loseConversation && messages.length < 2) {
        return "--lose-conversation needs a second message, which resumes the lost conversation";
      }
      if (modeAfterFirst !== undefined && messages.length < 2) {
        return "--mode-after-first needs a second message, which runs in that mode";
      }
      if (words !== undefined && !answers.some((answer) => answersThatTakeWords.has(answer))) {
        return "--words goes with --answer deny, keep-planning or pick";
      }
      return answerAfter === undefined || answers.length > 0 || "--answer-after goes with --answer";
    },
  ),
);

const readArguments = Effect.try(() =>
  parseArgs({
    args: argv.slice(2),
    options: {
      mode: { type: "string" },
      "without-project-trust": { type: "boolean", default: false },
      plan: { type: "boolean", default: false },
      model: { type: "string" },
      thinking: { type: "string" },
      ask: { type: "string", multiple: true, default: [] },
      "own-command": { type: "boolean", default: false },
      "stop-first-turn": { type: "boolean", default: false },
      "stop-last-turn": { type: "boolean", default: false },
      "mode-after-first": { type: "string" },
      "stop-tasks": { type: "boolean", default: false },
      "stop-each-task": { type: "boolean", default: false },
      "lose-conversation": { type: "boolean", default: false },
      answer: { type: "string", multiple: true, default: [] },
      words: { type: "string" },
      "answer-after": { type: "string" },
      "send-while-running": { type: "string" },
      when: { type: "string" },
      "then-stop": { type: "boolean", default: false },
      "image-while-running": { type: "string", multiple: true, default: [] },
      "await-title": { type: "boolean", default: false },
      "await-background": { type: "boolean", default: false },
      image: { type: "string", multiple: true, default: [] },
    },
    allowPositionals: true,
    strict: true,
  }),
).pipe(
  Effect.flatMap(({ positionals, values }) =>
    Schema.decodeUnknownEffect(RecordArguments)({
      name: positionals[0],
      messages: positionals.slice(1),
      permissionMode: values.mode,
      withoutProjectTrust: values["without-project-trust"],
      plan: values.plan,
      model: values.model,
      thinking: values.thinking,
      askRules: values.ask,
      ownCommand: values["own-command"],
      stopFirstTurn: values["stop-first-turn"],
      stopLastTurn: values["stop-last-turn"],
      modeAfterFirst: values["mode-after-first"],
      stopTasks: values["stop-tasks"],
      stopEachTask: values["stop-each-task"],
      loseConversation: values["lose-conversation"],
      answers: values.answer,
      words: values.words,
      answerAfter: values["answer-after"],
      sendWhileRunning: values["send-while-running"],
      when: values.when,
      thenStop: values["then-stop"],
      imagesWhileRunning: values["image-while-running"],
      awaitTitle: values["await-title"],
      awaitBackground: values["await-background"],
      images: values.image,
    }),
  ),
  Effect.mapError(() => new Usage({ message: usage })),
);

const sentIntoOf = (sent: {
  readonly text: string | undefined;
  readonly when: "tool" | "answer" | undefined;
  readonly thenStop: boolean;
  readonly images: ReadonlyArray<string>;
}): JourneyOptions["sendWhileRunning"] =>
  sent.text === undefined
    ? undefined
    : {
        text: sent.text,
        when: sent.when === "answer" ? "answerStreams" : "toolRuns",
        thenStop: sent.thenStop,
        ...(sent.images.length === 0 ? null : { images: sent.images }),
      };

const aboutSentInto = (sentInto: JourneyOptions["sendWhileRunning"]) =>
  sentInto === undefined
    ? null
    : {
        sentWhileRunning: {
          message: sentInto.text,
          once: sentInto.when === "toolRuns" ? "a tool call ran" : "the answer streamed",
          ...(sentInto.thenStop === true ? { thenStopped: true } : null),
          ...(sentInto.images === undefined
            ? null
            : { images: sentInto.images.map((file) => basename(file)) }),
        },
      };

const aboutTheRun = (run: {
  readonly projectTrust: boolean;
  readonly foldersOwnCommands: ReadonlyArray<string>;
  readonly stopFirstTurn: boolean;
  readonly stopLastTurn: boolean;
  readonly modeAfterFirst: PermissionMode | undefined;
  readonly stopTasks: boolean;
  readonly stopEachTask: boolean;
  readonly loseConversation: boolean;
  readonly sentInto: JourneyOptions["sendWhileRunning"];
  readonly titleCame: boolean;
  readonly awaitBackground: boolean;
}) => ({
  ...(run.projectTrust ? null : { projectTrust: "off" }),
  ...(run.foldersOwnCommands.length === 0 ? null : { foldersOwnCommands: run.foldersOwnCommands }),
  ...(run.stopFirstTurn ? { stopped: "the first Turn, once its answer streamed" } : null),
  ...(run.stopLastTurn ? { stoppedLast: "the last Turn, once it began" } : null),
  ...(run.modeAfterFirst === undefined
    ? null
    : { modeAfterFirst: `${run.modeAfterFirst}, once the first Turn had ended` }),
  ...(run.stopTasks
    ? {
        tasksStopped:
          "the first open Background Task after the last Turn, then the others with Stop all",
      }
    : null),
  ...(run.stopEachTask
    ? { tasksStopped: "each open Background Task after the last Turn, one after another" }
    : null),
  ...(run.loseConversation
    ? { lost: "the Harness Conversation's own file, before the second message" }
    : null),
  ...aboutSentInto(run.sentInto),
  ...(run.titleCame ? { title: "the Host kept until Claude Code made the title" } : null),
  ...(run.awaitBackground
    ? { background: "the Host kept until the background work and the Turns it started ended" }
    : null),
});

const foldersOwnCommandsOf = (ownCommand: boolean): ReadonlyArray<string> =>
  ownCommand ? [foldersOwnCommand.name] : [];

const aboutImages = (images: ReadonlyArray<string>) =>
  images.length === 0 ? null : { images: images.map((file) => basename(file)) };

const todoToolSwitchesSetOnlyInTheRecordersOwnEnvironment = [
  "CLAUDE_CODE_ENABLE_TODO_TOOLS",
  "CLAUDE_CODE_ENABLE_TASKS",
] as const;

const environmentOfTheRun = () => {
  const set = todoToolSwitchesSetOnlyInTheRecordersOwnEnvironment.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  return set.length === 0 ? null : { environment: Object.fromEntries(set) };
};

const program = Effect.gen(function* () {
  const {
    answerAfter,
    answers,
    askRules,
    awaitBackground,
    awaitTitle,
    images,
    imagesWhileRunning,
    loseConversation,
    messages,
    model,
    name,
    ownCommand,
    permissionMode,
    plan,
    sendWhileRunning,
    withoutProjectTrust,
    stopFirstTurn,
    stopLastTurn,
    modeAfterFirst,
    stopTasks,
    stopEachTask,
    thenStop,
    thinking,
    when,
    words,
  } = yield* readArguments;
  const sentInto = sentIntoOf({
    text: sendWhileRunning,
    when,
    thenStop,
    images: imagesWhileRunning,
  });
  const picks = picksOf({ model, effort: thinking });
  process.env["ANTHROPIC_MODEL"] ??= cheapestModel;
  const entries: Array<Entry> = [];
  const plansWritten = watchPlans();
  const taskListsWritten = watchTaskLists();
  const result = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, entries), messages, {
      projectTrust: !withoutProjectTrust,
      ...(permissionMode === undefined ? null : { permissionMode }),
      plan,
      ...(Object.keys(picks).length === 0 ? null : { picks }),
      ...(askRules.length === 0 ? null : { askRules }),
      ownCommand,
      stopFirstTurn,
      stopLastTurn,
      ...(modeAfterFirst === undefined ? null : { modeAfterFirst }),
      stopTasks,
      stopEachTask,
      loseConversation,
      replies: answers.map((answer) => repliesByAnswerName[answer]),
      ...(words === undefined ? null : { words }),
      ...(answerAfter === undefined ? null : { replyAfter: Duration.seconds(answerAfter) }),
      sendWhileRunning: sentInto,
      awaitTitle,
      awaitBackground,
      images,
    }),
  );
  const plansLeft = plansWritten();
  const taskListsLeft = taskListsWritten(
    new Set(
      entries.flatMap((entry) =>
        "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
          ? [entry.out.session_id]
          : [],
      ),
    ),
  );
  const titleCame = titlesOf(result.rowsTold).length >= 2;
  const foldersOwn = foldersOwnCommandsOf(ownCommand);
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages,
    ...aboutImages(images),
    ...(permissionMode === undefined ? null : { permissionMode }),
    ...(plan ? { plan } : null),
    ...(Object.keys(picks).length === 0 ? null : { picks }),
    ...(askRules.length === 0 ? null : { askRules }),
    ...aboutTheRun({
      projectTrust: !withoutProjectTrust,
      foldersOwnCommands: foldersOwn,
      stopFirstTurn,
      stopLastTurn,
      modeAfterFirst,
      stopTasks,
      stopEachTask,
      loseConversation,
      sentInto,
      titleCame,
      awaitBackground,
    }),
    ...environmentOfTheRun(),
    ...(answers.length === 0
      ? null
      : { requests: answers, ...(words === undefined ? null : { words }) }),
    model: init?.model ?? null,
    claudeCode: init?.claude_code_version ?? null,
  };

  const lines = [{ about }, ...entries.flatMap((entry) => tidied(entry, new Set(foldersOwn)))].map(
    (line) =>
      replacements(result.workingFolder).reduce(
        (text, [path, replacement]) => text.replaceAll(path, replacement),
        JSON.stringify(line),
      ),
  );
  const file = join(recordingsFolder, `${name}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  yield* Console.log(`Wrote ${lines.length} lines to ${file}.`);
  yield* tellWhatToRemove({ plans: plansLeft, taskLists: taskListsLeft });
  if (awaitTitle && !titleCame) {
    yield* Console.log("No title came for the first message: the recording holds no made title.");
  }
});

NodeRuntime.runMain(program);

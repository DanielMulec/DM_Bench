/**
 * Makes a recording of the real Claude Code: `node scripts/record.ts <name> [--mode <mode>]
 * [--plan] [--model <model>] [--thinking <level>] [--ask <rule>]… [--stop-first-turn]
 * [--lose-conversation] [--answer allow|deny|approve|keep-planning|pick|stop]… [--words
 * <words>] [--answer-after <seconds>] [--send-while-running <message> [--when tool|answer]
 * [--then-stop]] [--await-title] <message>…`, run from this package on a Mac where Claude
 * Code is signed in. It runs the journey of the live check, which first takes Claude Code's
 * start-up answer, with the messages, one Turn each in one Session set to the Permission Mode
 * `--mode` names, with Plan on when `--plan` is given, picking the Model and thinking level
 * `--model` and `--thinking` name as Claude Code names them, and with each `--ask`
 * rule in the scratch folder's own settings of Claude Code, the first stopped by the user
 * while its answer streams when `--stop-first-turn` is given, the Harness Conversation's own
 * file moved away before the second message when `--lose-conversation` is given, the first
 * Harness Request answered as the first `--answer` says, each later one as the next, and the
 * rest as the last (a denial and keeping on planning with the words given, picking with the
 * words as the own answer to the last question), each after it waited `--answer-after`
 * seconds when that is given, with `--send-while-running` a message sent into the first Turn
 * once a tool call of it runs, or with `--when answer` once its answer streams, and the Turn
 * stopped once that message is saved when `--then-stop` is given, on the cheapest Model, with
 * `--await-title` the Host kept until Claude Code made the title for the first message, and
 * writes what the Harness Adapter
 * handed to the Agent SDK and what the Agent SDK delivered, the title call's too, with the
 * title a new conversation was started with and each name written into one, to
 * `recordings/<name>.jsonl`,
 * without what tells about this Mac's installation or account. It names the plan files Claude
 * Code wrote into its own folder of plans meanwhile, to be removed. `recordings/README.md`
 * has the way.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, DateTime, Duration, Effect, Schema } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv } from "node:process";
import { parseArgs } from "node:util";

import { PermissionMode } from "@dm-bench/core/shapes";

import { agentSdk } from "../src/host.ts";
import { picksOf } from "../src/options.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import { cheapestModel, liveJourney, watchPlans } from "./journey.ts";
import { titlesOf } from "./journey-steps.ts";
import type { JourneyOptions, RequestReply } from "./journey-types.ts";

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const usage =
  "Run it as: node scripts/record.ts <name> [--mode askForApproval|acceptEdits|approveForMe|fullAccess] [--plan] [--model <model>] [--thinking <level>] [--ask <rule>]… [--stop-first-turn] [--lose-conversation] [--answer allow|deny|approve|keep-planning|pick|stop]… [--words <words>] [--answer-after <seconds>] [--send-while-running <message> [--when tool|answer] [--then-stop]] [--await-title] <message> [<message>…]";

// The replies the recorder takes, by the name `--answer` gives them.
const replies = {
  allow: "allow",
  deny: "deny",
  approve: "approve",
  "keep-planning": "keepPlanning",
  pick: "pick",
  stop: "stop",
} as const satisfies Record<string, RequestReply>;

const Reply = Schema.Literals(["allow", "deny", "approve", "keep-planning", "pick", "stop"]);

// The replies that take words.
const withWords: ReadonlySet<string> = new Set(["deny", "keep-planning", "pick"]);

// The recording's name, which names its file, its messages, the Session's Permission Mode and
// Plan, the rules that ask, whether the first Turn is stopped, whether the Harness
// Conversation's own file is moved away before the second message, and how the Harness
// Requests are answered.
const RecordArguments = Schema.Struct({
  name: Schema.String.check(
    Schema.makeFilter(
      (name: string) =>
        /^[a-z0-9-]+$/u.test(name) || "a recording's name has lowercase letters, digits and -",
    ),
  ),
  messages: Schema.NonEmptyArray(Schema.String),
  permissionMode: Schema.optional(PermissionMode),
  plan: Schema.Boolean,
  model: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  askRules: Schema.Array(Schema.String),
  stopFirstTurn: Schema.Boolean,
  loseConversation: Schema.Boolean,
  answers: Schema.Array(Reply),
  words: Schema.optional(Schema.String),
  answerAfter: Schema.optional(Schema.FiniteFromString.check(Schema.isGreaterThan(0))),
  sendWhileRunning: Schema.optional(Schema.String),
  when: Schema.optional(Schema.Literals(["tool", "answer"])),
  thenStop: Schema.Boolean,
  awaitTitle: Schema.Boolean,
}).check(
  Schema.makeFilter(
    ({ sendWhileRunning, thenStop, when }) =>
      sendWhileRunning !== undefined ||
      (when === undefined && !thenStop) ||
      "--when and --then-stop go with --send-while-running",
  ),
  Schema.makeFilter(({ answerAfter, answers, loseConversation, messages, words }) => {
    if (loseConversation && messages.length < 2) {
      return "--lose-conversation needs a second message, which resumes the lost conversation";
    }
    if (words !== undefined && !answers.some((answer) => withWords.has(answer))) {
      return "--words goes with --answer deny, keep-planning or pick";
    }
    return answerAfter === undefined || answers.length > 0 || "--answer-after goes with --answer";
  }),
);

const readArguments = Effect.try(() =>
  parseArgs({
    args: argv.slice(2),
    options: {
      mode: { type: "string" },
      plan: { type: "boolean", default: false },
      model: { type: "string" },
      thinking: { type: "string" },
      ask: { type: "string", multiple: true, default: [] },
      "stop-first-turn": { type: "boolean", default: false },
      "lose-conversation": { type: "boolean", default: false },
      answer: { type: "string", multiple: true, default: [] },
      words: { type: "string" },
      "answer-after": { type: "string" },
      "send-while-running": { type: "string" },
      when: { type: "string" },
      "then-stop": { type: "boolean", default: false },
      "await-title": { type: "boolean", default: false },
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
      plan: values.plan,
      model: values.model,
      thinking: values.thinking,
      askRules: values.ask,
      stopFirstTurn: values["stop-first-turn"],
      loseConversation: values["lose-conversation"],
      answers: values.answer,
      words: values.words,
      answerAfter: values["answer-after"],
      sendWhileRunning: values["send-while-running"],
      when: values.when,
      thenStop: values["then-stop"],
      awaitTitle: values["await-title"],
    }),
  ),
  Effect.mapError(() => new Usage({ message: usage })),
);

// The message sent into the first Turn while it runs, once a tool call runs unless `--when`
// names the answer, and whether the Turn is stopped then; none when none is named.
const sentIntoOf = (
  text: string | undefined,
  when: "tool" | "answer" | undefined,
  thenStop: boolean,
): JourneyOptions["sendWhileRunning"] =>
  text === undefined
    ? undefined
    : { text, when: when === "answer" ? "answerStreams" : "toolRuns", thenStop };

// What a recording's first line says of the message sent into the first Turn, if one was.
const aboutSentInto = (sentInto: JourneyOptions["sendWhileRunning"]) =>
  sentInto === undefined
    ? null
    : {
        sentWhileRunning: {
          message: sentInto.text,
          once: sentInto.when === "toolRuns" ? "a tool call ran" : "the answer streamed",
          ...(sentInto.thenStop === true ? { thenStopped: true } : null),
        },
      };

// What a recording's first line says of how its Turns were run, beside its messages.
const aboutTheRun = (run: {
  readonly stopFirstTurn: boolean;
  readonly loseConversation: boolean;
  readonly sentInto: JourneyOptions["sendWhileRunning"];
  readonly titleCame: boolean;
}) => ({
  ...(run.stopFirstTurn ? { stopped: "the first Turn, once its answer streamed" } : null),
  ...(run.loseConversation
    ? { lost: "the Harness Conversation's own file, before the second message" }
    : null),
  ...aboutSentInto(run.sentInto),
  ...(run.titleCame ? { title: "the Host kept until Claude Code made the title" } : null),
});

const program = Effect.gen(function* () {
  const {
    answerAfter,
    answers,
    askRules,
    awaitTitle,
    loseConversation,
    messages,
    model,
    name,
    permissionMode,
    plan,
    sendWhileRunning,
    stopFirstTurn,
    thenStop,
    thinking,
    when,
    words,
  } = yield* readArguments;
  const sentInto = sentIntoOf(sendWhileRunning, when, thenStop);
  const picks = picksOf({ model, effort: thinking });
  // The cheapest Model, unless the one who records names another.
  process.env["ANTHROPIC_MODEL"] ??= cheapestModel;
  const entries: Array<Entry> = [];
  const plansWritten = watchPlans();
  const result = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, entries), messages, {
      ...(permissionMode === undefined ? null : { permissionMode }),
      plan,
      ...(Object.keys(picks).length === 0 ? null : { picks }),
      ...(askRules.length === 0 ? null : { askRules }),
      stopFirstTurn,
      loseConversation,
      replies: answers.map((answer) => replies[answer]),
      ...(words === undefined ? null : { words }),
      ...(answerAfter === undefined ? null : { replyAfter: Duration.seconds(answerAfter) }),
      sendWhileRunning: sentInto,
      awaitTitle,
    }),
  );
  const plansLeft = plansWritten();
  // The first message's title, then the one Claude Code made, when it came.
  const titleCame = titlesOf(result.rowsTold).length >= 2;
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages,
    ...(permissionMode === undefined ? null : { permissionMode }),
    ...(plan ? { plan } : null),
    ...(Object.keys(picks).length === 0 ? null : { picks }),
    ...(askRules.length === 0 ? null : { askRules }),
    ...aboutTheRun({ stopFirstTurn, loseConversation, sentInto, titleCame }),
    ...(answers.length === 0
      ? null
      : { requests: answers, ...(words === undefined ? null : { words }) }),
    model: init?.model ?? null,
    claudeCode: init?.claude_code_version ?? null,
  };

  const lines = [{ about }, ...entries.flatMap(tidied)].map((line) =>
    replacements(result.workingFolder).reduce(
      (text, [path, replacement]) => text.replaceAll(path, replacement),
      JSON.stringify(line),
    ),
  );
  const file = join(recordingsFolder, `${name}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  yield* Console.log(`Wrote ${lines.length} lines to ${file}.`);
  for (const plan of plansLeft) {
    yield* Console.log(`Plan mode left this plan file; remove it: ${plan}`);
  }
  if (awaitTitle && !titleCame) {
    yield* Console.log("No title came for the first message: the recording holds no made title.");
  }
});

NodeRuntime.runMain(program);

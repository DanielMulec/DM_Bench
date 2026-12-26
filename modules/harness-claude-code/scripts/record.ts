/**
 * Makes a recording of the real Claude Code: `node scripts/record.ts <name> [--mode <mode>]
 * [--plan] [--ask <rule>]… [--stop-first-turn] [--lose-conversation] [--answer
 * allow|deny|stop [--words <words>] [--answer-after <seconds>]] <message>…`, run from this
 * package on a Mac where Claude Code is signed in. It runs the journey of the live check with
 * the messages, one Turn each in one Session set to the Permission Mode `--mode` names, with
 * Plan on when `--plan` is given, and with each `--ask` rule in the scratch folder's own
 * settings of Claude Code, the first stopped by the user while its answer
 * streams when `--stop-first-turn` is given, the Harness Conversation's own file moved away
 * before the second message when `--lose-conversation` is given, each Harness Request allowed, denied with the
 * words given or stopped as `--answer` says, each after it waited `--answer-after` seconds
 * when that is given, on the cheapest Model, and writes what the
 * Harness Adapter handed to the Agent SDK and what the Agent SDK delivered to
 * `recordings/<name>.jsonl`, without what tells about this Mac's installation or account.
 * `recordings/README.md` has the way.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, DateTime, Duration, Effect, Schema } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv } from "node:process";
import { parseArgs } from "node:util";

import { Allow, Deny, PermissionMode } from "@dm-bench/core/shapes";

import { agentSdk } from "../src/host.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import { cheapestModel, liveJourney } from "./journey.ts";
import type { RequestReply } from "./journey.ts";

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const usage =
  "Run it as: node scripts/record.ts <name> [--mode askForApproval|acceptEdits|approveForMe|fullAccess] [--plan] [--ask <rule>]… [--stop-first-turn] [--lose-conversation] [--answer allow|deny|stop [--words <words>] [--answer-after <seconds>]] <message> [<message>…]";

// The recording's name, which names its file, its messages, the Session's Permission Mode and
// Plan, the rules that ask, whether the first Turn is stopped, whether the Harness Conversation's own file is moved away before the second
// message, and how each Harness Request is answered.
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
  askRules: Schema.Array(Schema.String),
  stopFirstTurn: Schema.Boolean,
  loseConversation: Schema.Boolean,
  answer: Schema.optional(Schema.Literals(["allow", "deny", "stop"])),
  words: Schema.optional(Schema.String),
  answerAfter: Schema.optional(Schema.FiniteFromString.check(Schema.isGreaterThan(0))),
}).check(
  Schema.makeFilter(({ answer, answerAfter, loseConversation, messages, words }) => {
    if (loseConversation && messages.length < 2) {
      return "--lose-conversation needs a second message, which resumes the lost conversation";
    }
    if (words !== undefined && answer !== "deny") {
      return "--words goes with --answer deny";
    }
    return answerAfter === undefined || answer !== undefined || "--answer-after goes with --answer";
  }),
);

const replyOf = (
  answer: "allow" | "deny" | "stop" | undefined,
  words: string | undefined,
): RequestReply | undefined => {
  switch (answer) {
    case undefined:
      return undefined;
    case "allow":
      return new Allow({});
    case "deny":
      return new Deny({ words: words ?? null });
    case "stop":
      return "stop";
  }
};

const readArguments = Effect.try(() =>
  parseArgs({
    args: argv.slice(2),
    options: {
      mode: { type: "string" },
      plan: { type: "boolean", default: false },
      ask: { type: "string", multiple: true, default: [] },
      "stop-first-turn": { type: "boolean", default: false },
      "lose-conversation": { type: "boolean", default: false },
      answer: { type: "string" },
      words: { type: "string" },
      "answer-after": { type: "string" },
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
      askRules: values.ask,
      stopFirstTurn: values["stop-first-turn"],
      loseConversation: values["lose-conversation"],
      answer: values.answer,
      words: values.words,
      answerAfter: values["answer-after"],
    }),
  ),
  Effect.mapError(() => new Usage({ message: usage })),
);

const program = Effect.gen(function* () {
  const {
    answer,
    answerAfter,
    askRules,
    loseConversation,
    messages,
    name,
    permissionMode,
    plan,
    stopFirstTurn,
    words,
  } = yield* readArguments;
  const reply = replyOf(answer, words);
  // The cheapest Model, unless the one who records names another.
  process.env["ANTHROPIC_MODEL"] ??= cheapestModel;
  const entries: Array<Entry> = [];
  const result = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, entries), messages, {
      ...(permissionMode === undefined ? null : { permissionMode }),
      plan,
      ...(askRules.length === 0 ? null : { askRules }),
      stopFirstTurn,
      loseConversation,
      ...(reply === undefined ? null : { reply }),
      ...(answerAfter === undefined ? null : { replyAfter: Duration.seconds(answerAfter) }),
    }),
  );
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
    ...(askRules.length === 0 ? null : { askRules }),
    ...(stopFirstTurn ? { stopped: "the first Turn, once its answer streamed" } : null),
    ...(loseConversation
      ? { lost: "the Harness Conversation's own file, before the second message" }
      : null),
    ...(answer === undefined
      ? null
      : { requests: answer, ...(words === undefined ? null : { words }) }),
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
});

NodeRuntime.runMain(program);

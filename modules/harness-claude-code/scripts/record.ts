/**
 * Makes a recording of the real Claude Code: `node scripts/record.ts <name> <message>…`, run
 * from this package on a Mac where Claude Code is signed in. It runs the journey of the live
 * check with the messages, one Turn each in one Session, on the cheapest Model, and writes
 * what the Harness Adapter handed to the Agent SDK and what the Agent SDK delivered to
 * `recordings/<name>.jsonl`, without what tells about this Mac's installation or account.
 * `recordings/README.md` has the way.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, DateTime, Effect } from "effect";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { argv } from "node:process";

import { agentSdk } from "../src/host.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { cheapestModel, liveJourney } from "./journey.ts";

// What a recording leaves out: the account's usage and limits, and what lists this Mac's
// hooks, Skills, Plugins and commands.
const leftOut = new Set([
  "rate_limit_event",
  "system/hook_started",
  "system/hook_progress",
  "system/hook_response",
  "system/commands_changed",
]);
// Of the first message, the fields that say what the conversation is.
const keptOfInit = new Set([
  "type",
  "subtype",
  "session_id",
  "uuid",
  "cwd",
  "model",
  "permissionMode",
  "claude_code_version",
  "apiKeySource",
  "user_message_uuids",
]);

const kindOf = (message: object): string => {
  const type = "type" in message ? String(message.type) : "";
  return "subtype" in message ? `${type}/${String(message.subtype)}` : type;
};

// Of every message, the fields that tell about the account rather than the conversation.
const accountFields = new Set(["credential_expires_at"]);

const withoutAccountFields = (message: object): object =>
  Object.fromEntries(Object.entries(message).filter(([key]) => !accountFields.has(key)));

// A line of the recording as it is written: without what is left out.
const tidied = (entry: Entry): ReadonlyArray<object> => {
  if (!("out" in entry)) {
    return [entry];
  }
  const kind = kindOf(entry.out);
  if (leftOut.has(kind) || leftOut.has(entry.out.type)) {
    return [];
  }
  // The streamed pieces of a tool call's input: a path in them can be cut in two and so
  // escape the replacement below. The whole input follows in the assistant message.
  if (
    entry.out.type === "stream_event" &&
    entry.out.event.type === "content_block_delta" &&
    entry.out.event.delta.type === "input_json_delta"
  ) {
    return [];
  }
  if (kind === "system/init") {
    const kept = Object.entries(entry.out).filter(([key]) => keptOfInit.has(key));
    return [{ t: entry.t, out: Object.fromEntries(kept) }];
  }
  return [{ t: entry.t, out: withoutAccountFields(entry.out) }];
};

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const [name, ...messages] = argv.slice(2);

// The paths that tell about this Mac, and what a recording says in their place: the scratch
// folder's, also as Claude Code names its folder of a project after it, a folder Claude Code
// was told to keep its own files in, Claude Code's folder for temporary files, which holds
// the account's number, and the home folder.
const replacements = (workingFolder: ReadonlyArray<string>) => [
  ...workingFolder.flatMap((path) => [
    [path, "/scratch/work"] as const,
    [path.replaceAll(/[^a-zA-Z0-9]/gu, "-"), "-scratch-work"] as const,
  ]),
  ...(process.env["CLAUDE_CONFIG_DIR"] === undefined
    ? []
    : [[process.env["CLAUDE_CONFIG_DIR"], "/Users/someone/.claude"] as const]),
  [`/private/tmp/claude-${process.getuid?.() ?? ""}`, "/tmp/claude-someone"] as const,
  [`/tmp/claude-${process.getuid?.() ?? ""}`, "/tmp/claude-someone"] as const,
  [homedir(), "/Users/someone"] as const,
];

const program = Effect.gen(function* () {
  if (name === undefined || messages.length === 0 || !/^[a-z0-9-]+$/u.test(name)) {
    return yield* new Usage({
      message: "Run it as: node scripts/record.ts <name> <message> [<message>…]",
    });
  }
  // The cheapest Model, unless the one who records names another.
  process.env["ANTHROPIC_MODEL"] ??= cheapestModel;
  const entries: Array<Entry> = [];
  const result = yield* Effect.scoped(liveJourney(recordingThrough(agentSdk, entries), messages));
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages,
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

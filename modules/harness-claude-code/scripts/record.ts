/**
 * Makes a recording of the real Claude Code: `node scripts/record.ts <name>
 * [--stop-first-turn] <message>…`, run from this package on a Mac where Claude Code is signed
 * in. It runs the journey of the live check with the messages, one Turn each in one Session,
 * the first stopped by the user while its answer streams when `--stop-first-turn` is given,
 * on the cheapest Model, and writes what the Harness Adapter handed to the Agent SDK and what
 * the Agent SDK delivered to `recordings/<name>.jsonl`, without what tells about this Mac's
 * installation or account.
 * `recordings/README.md` has the way.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, DateTime, Effect, Schema } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv } from "node:process";
import { parseArgs } from "node:util";

import { agentSdk } from "../src/host.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import { cheapestModel, liveJourney } from "./journey.ts";

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const usage = "Run it as: node scripts/record.ts <name> [--stop-first-turn] <message> [<message>…]";

// The recording's name, which names its file, its messages, and whether the first Turn is
// stopped.
const RecordArguments = Schema.Struct({
  name: Schema.String.check(
    Schema.makeFilter(
      (name: string) =>
        /^[a-z0-9-]+$/u.test(name) || "a recording's name has lowercase letters, digits and -",
    ),
  ),
  messages: Schema.NonEmptyArray(Schema.String),
  stopFirstTurn: Schema.Boolean,
});

const readArguments = Effect.try(() =>
  parseArgs({
    args: argv.slice(2),
    options: { "stop-first-turn": { type: "boolean", default: false } },
    allowPositionals: true,
    strict: true,
  }),
).pipe(
  Effect.flatMap(({ positionals, values }) =>
    Schema.decodeUnknownEffect(RecordArguments)({
      name: positionals[0],
      messages: positionals.slice(1),
      stopFirstTurn: values["stop-first-turn"],
    }),
  ),
  Effect.mapError(() => new Usage({ message: usage })),
);

const program = Effect.gen(function* () {
  const { messages, name, stopFirstTurn } = yield* readArguments;
  // The cheapest Model, unless the one who records names another.
  process.env["ANTHROPIC_MODEL"] ??= cheapestModel;
  const entries: Array<Entry> = [];
  const result = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, entries), messages, { stopFirstTurn }),
  );
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages,
    ...(stopFirstTurn ? { stopped: "the first Turn, once its answer streamed" } : null),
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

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
import { join } from "node:path";
import { argv } from "node:process";

import { agentSdk } from "../src/host.ts";
import { recordingThrough, recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import { cheapestModel, liveJourney } from "./journey.ts";

class Usage extends Data.TaggedError("Usage")<{ readonly message: string }> {}

const [name, ...messages] = argv.slice(2);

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

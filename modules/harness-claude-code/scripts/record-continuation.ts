/**
 * Makes the recording `continued-turn`: a first Turn that the Host's clean stop cuts while its command
 * runs, and the Turn that DM Bench's own message goes on with at the next start (#108).
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, DateTime, Effect } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { agentSdk } from "../src/host.ts";
import { recordingsFolder, recordingThrough } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";
import { cutTask, liveContinuation } from "./continuation-journey.ts";
import { cheapPicks, tellWhatToRemove, watchPlans } from "./journey.ts";

const program = Effect.gen(function* () {
  const entries: Array<Entry> = [];
  const plansWritten = watchPlans();
  const { workingFolder } = yield* Effect.scoped(
    liveContinuation(recordingThrough(agentSdk, entries), "quit"),
  );
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages: [cutTask],
    picks: cheapPicks,
    projectTrust: "off",
    restarted: "the Host, stopped cleanly while the first Turn's command ran, and started again",
    model: init?.model ?? null,
    claudeCode: init?.claude_code_version ?? null,
  };
  const lines = [{ about }, ...entries.flatMap((entry) => tidied(entry, new Set()))].map((line) =>
    replacements(workingFolder).reduce(
      (text, [path, replacement]) => text.replaceAll(path, replacement),
      JSON.stringify(line),
    ),
  );
  const file = join(recordingsFolder, "continued-turn.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  yield* Console.log(`Wrote ${lines.length} lines to ${file}.`);
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
});

NodeRuntime.runMain(program);

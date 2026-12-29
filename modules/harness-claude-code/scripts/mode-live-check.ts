/**
 * The live check of #93 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { recordingThrough } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { cheapestModel, liveJourney, tellWhatToRemove, watchPlans } from "./journey.ts";
import { modeChange, modeChangeChecks, modeChangeOptions } from "./live-checks/mode-change.ts";
import type { SeenAfterTheFirst } from "./live-checks/mode-change.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";

const program = Effect.gen(function* () {
  process.env["ANTHROPIC_MODEL"] = cheapestModel;
  yield* Console.log(`Live check of a changed Permission Mode on ${cheapestModel}…`);
  const entries: Array<Entry> = [];
  const seen: SeenAfterTheFirst = { processes: [] };
  const plansWritten = watchPlans();
  const result = yield* Effect.scoped(
    liveJourney(recordingThrough(agentSdk, entries), modeChange, modeChangeOptions(seen)),
  );
  const checks = yield* report(
    'A Turn under "Ask for approval", then the Session set to "Accept edits", then a Turn that writes a file:',
    modeChangeChecks(result, entries, seen),
  );
  yield* Console.log(`After the first Turn: ${JSON.stringify(seen.processes)}`);
  yield* Console.log(`While the second answered: ${JSON.stringify(result.runningDuringTurn)}`);
  yield* Console.log(
    `Queries: ${JSON.stringify(entries.flatMap((entry) => ("query" in entry ? [entry.query] : [])))}`,
  );
  for (const left of result.leftAfterStop) {
    yield* Console.log(`Left: ${left}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

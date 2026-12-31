/**
 * The live check of #93 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { liveModeChange, modeChangeChecks, modeChangeHeading } from "./live-checks/mode-change.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a changed Permission Mode on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const run = yield* Effect.scoped(liveModeChange(agentSdk));
  const checks = yield* report(modeChangeHeading, modeChangeChecks(run));
  yield* Console.log(`After the first Turn: ${JSON.stringify(run.afterTheFirst)}`);
  yield* Console.log(`While the second answered: ${JSON.stringify(run.result.runningDuringTurn)}`);
  yield* Console.log(
    `Queries: ${JSON.stringify(run.entries.flatMap((entry) => ("query" in entry ? [entry.query] : [])))}`,
  );
  for (const left of run.result.leftAfterStop) {
    yield* Console.log(`Left: ${described(left)}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

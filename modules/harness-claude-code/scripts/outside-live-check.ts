/**
 * The live check of a conversation that went on outside DM Bench alone (#88, #96), against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import {
  liveOutsideTurn,
  outsideTurnChecks,
  outsideTurnHeading,
} from "./live-checks/outside-turn.ts";
import type { FirstProcess } from "./live-checks/outside-turn.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const checked = Effect.fnUntraced(function* (firstProcess: FirstProcess) {
  const run = yield* Effect.scoped(liveOutsideTurn(agentSdk, firstProcess));
  const checks = yield* report(outsideTurnHeading[firstProcess], outsideTurnChecks(run));
  yield* Console.log(`  Conversation: ${run.conversationId ?? "none"}`);
  yield* Console.log(`  After the first Turn: ${JSON.stringify(run.afterTheFirst)}`);
  yield* Console.log(`  After the turn outside: ${JSON.stringify(run.afterTheOutside)}`);
  yield* Console.log(`  The turn outside: ${JSON.stringify(run.outside)}`);
  yield* Console.log(
    `  While the second answered: ${JSON.stringify(run.result.runningDuringTurn)}`,
  );
  yield* Console.log(
    `  Queries: ${JSON.stringify(run.entries.flatMap((entry) => ("query" in entry ? [entry.query] : [])))}`,
  );
  for (const left of run.result.leftAfterStop) {
    yield* Console.log(`  Left: ${described(left)}`);
  }
  return checks;
});

const program = Effect.gen(function* () {
  yield* Console.log(
    `Live check of a conversation that went on outside DM Bench, on ${cheapestModel}…`,
  );
  const plansWritten = watchPlans();
  const checks = [...(yield* checked("idle")), ...(yield* checked("ended"))];
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

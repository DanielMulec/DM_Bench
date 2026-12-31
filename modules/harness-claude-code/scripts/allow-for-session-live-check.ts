/**
 * The live check of #97 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import {
  allowForSessionChecks,
  allowForSessionHeading,
  asksOf,
  liveAllowForSession,
} from "./live-checks/allow-for-session.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of "Allow for this Session" on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const run = yield* Effect.scoped(liveAllowForSession(agentSdk));
  const checks = yield* report(allowForSessionHeading, allowForSessionChecks(run));
  for (const { answer, ask } of asksOf(run.entries)) {
    yield* Console.log(
      `Asked about ${ask.tool} with ${JSON.stringify(ask.suggestions ?? null)}, suppressAlwaysAllowRule ${String(ask.suppressAlwaysAllowRule ?? false)}; answered ${JSON.stringify(answer)}`,
    );
  }
  yield* Console.log(`After the first Turn: ${JSON.stringify(run.afterTheFirst)}`);
  yield* Console.log(`While the second answered: ${JSON.stringify(run.result.runningDuringTurn)}`);
  yield* Console.log(`In the working folder: ${JSON.stringify(run.result.inWorkingFolder)}`);
  for (const left of run.result.leftAfterStop) {
    yield* Console.log(`Left: ${described(left)}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

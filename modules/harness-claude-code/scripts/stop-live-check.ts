/**
 * The live check of #95 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import {
  liveTurnStop,
  logTurnStop,
  turnStopChecks,
  turnStopHeading,
} from "./live-checks/turn-stop.ts";
import { described } from "./processes.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a Turn stopped while a command runs, on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const stopped = yield* liveTurnStop(agentSdk);
  const checks = yield* report(turnStopHeading, turnStopChecks(stopped));
  yield* logTurnStop(stopped);
  for (const left of stopped.result.leftAfterStop) {
    yield* Console.log(`Left after the Host stopped: ${described(left)}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

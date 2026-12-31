/**
 * The live check of #89 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Duration, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel } from "./journey.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { warmChecks } from "./live-checks/warm.ts";
import { described } from "./processes.ts";
import { liveWarmJourney } from "./warm-journey.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a warm Claude Code on ${cheapestModel}…`);
  const result = yield* Effect.scoped(liveWarmJourney(agentSdk, Duration.minutes(3)));
  const checks = yield* report(
    "Claude Code's process between the Turns of a Session:",
    warmChecks(result),
  );
  yield* Console.log(`Processes after each Turn: ${JSON.stringify(result.processesAfterEachTurn)}`);
  yield* Console.log(`After the idle time: ${JSON.stringify(result.afterTheIdleTime)}`);
  yield* Console.log(`Ended by its id: ${JSON.stringify(result.runningBeforeTheKill)}`);
  yield* Console.log(`Running as the Host stopped: ${JSON.stringify(result.runningBeforeStop)}`);
  for (const left of [...result.leftAfterTheKill, ...result.leftAfterStop]) {
    yield* Console.log(`Left: ${described(left)}`);
  }
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

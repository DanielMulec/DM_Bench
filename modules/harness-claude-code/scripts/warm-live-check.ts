/**
 * The live check of #89 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, Duration, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel } from "./journey.ts";
import { warmChecks } from "./live-checks/warm.ts";
import { liveWarmJourney } from "./warm-journey.ts";

class LiveCheckFailed extends Data.TaggedError("LiveCheckFailed")<{ readonly message: string }> {}

const program = Effect.gen(function* () {
  process.env["ANTHROPIC_MODEL"] = cheapestModel;
  yield* Console.log(`Live check of a warm Claude Code on ${cheapestModel}…`);
  const result = yield* Effect.scoped(liveWarmJourney(agentSdk, Duration.minutes(3)));
  const checks = warmChecks(result);
  yield* Console.log("Claude Code's process between the Turns of a Session:");
  for (const [check, passed] of checks) {
    yield* Console.log(`${passed ? "pass" : "FAIL"}  ${check}`);
  }
  yield* Console.log(`Processes after each Turn: ${JSON.stringify(result.afterEach)}`);
  yield* Console.log(`After the idle time: ${JSON.stringify(result.afterTheIdleTime)}`);
  yield* Console.log(`Ended by its id: ${JSON.stringify(result.ended)}`);
  for (const left of [...result.leftAfterTheEnd, ...result.leftAfterStop]) {
    yield* Console.log(`Left: ${left}`);
  }
  const failed = checks.filter(([, passed]) => !passed).length;
  if (failed > 0) {
    return yield* new LiveCheckFailed({ message: `${failed} of ${checks.length} checks failed.` });
  }
  yield* Console.log(`The live check passed: ${checks.length} checks.`);
});

NodeRuntime.runMain(program);

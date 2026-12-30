/**
 * The live check of #107 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel } from "./journey.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { sentAgainChecks, sentAgainHeading } from "./live-checks/sent-again.ts";
import { liveSentAgain } from "./sent-again-journey.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a message sent again, on ${cheapestModel}…`);
  const result = yield* Effect.scoped(liveSentAgain(agentSdk));
  const checks = yield* report(sentAgainHeading, sentAgainChecks(result));
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

/**
 * The live check of #101 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { cheapestModelCheck } from "./live-checks/check.ts";
import {
  liveTwoMessages,
  twoMessagesChecks,
  twoMessagesHeading,
} from "./live-checks/hand-overs.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of handing messages to Claude Code on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const twoMessages = yield* liveTwoMessages(agentSdk);
  const checks = yield* report(twoMessagesHeading, [
    ...twoMessagesChecks(twoMessages),
    cheapestModelCheck(twoMessages.result),
  ]);
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  for (const left of twoMessages.result.leftAfterStop) {
    yield* Console.log(`Left after the Host stopped: ${described(left)}`);
  }
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

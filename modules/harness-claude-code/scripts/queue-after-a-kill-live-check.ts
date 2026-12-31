/**
 * The live check of #106 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { queueAfterAKillChecks, queueAfterAKillHeading } from "./live-checks/queue-after-a-kill.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";
import { liveQueueAfterAKill } from "./queue-after-a-kill-journey.ts";

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a queue whose Host is killed, on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const result = yield* Effect.scoped(liveQueueAfterAKill(agentSdk)).pipe(
    Effect.ensuring(
      Effect.suspend(() => tellWhatToRemove({ plans: plansWritten(), taskLists: [] })),
    ),
  );
  const checks = yield* report(queueAfterAKillHeading, queueAfterAKillChecks(result));
  for (const left of result.leftAtTheEnd) {
    yield* Console.log(`Left after the Host stopped: ${described(left)}`);
  }
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

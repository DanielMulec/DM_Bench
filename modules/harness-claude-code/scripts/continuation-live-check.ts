/**
 * The live check of #108 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { liveContinuation } from "./continuation-journey.ts";
import type { ContinuationSeen } from "./continuation-journey.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { continuationChecks, continuationHeading } from "./live-checks/continuation.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const told = Effect.fnUntraced(function* ({
  after,
  conversation,
  leftAfterTheCut,
  leftAtTheEnd,
  pid,
  steps,
}: ContinuationSeen) {
  yield* Console.log(`  The Host's process: ${pid ?? "this one, stopped cleanly"}`);
  yield* Console.log(
    `  The command's lines at the cut: ${steps.atTheCut}; at the end: ${steps.atTheEnd}`,
  );
  yield* Console.log("  Claude Code's conversation after the cut:");
  for (const line of conversation.afterTheCut) {
    yield* Console.log(`    ${line}`);
  }
  yield* Console.log("  What came in it after the next start:");
  for (const line of conversation.atTheEnd.slice(conversation.afterTheCut.length)) {
    yield* Console.log(`    ${line}`);
  }
  yield* Console.log("  The Session at the end:");
  for (const { closing, content } of after.items) {
    yield* Console.log(`    ${closing ?? "open"} ${JSON.stringify(content)}`);
  }
  for (const left of [...leftAfterTheCut, ...leftAtTheEnd]) {
    yield* Console.log(`  Left: ${described(left)}`);
  }
});

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of Turns that go on after a restart, on ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const seen = yield* Effect.forEach(["killed", "quit"] as const, (how) =>
    Effect.scoped(liveContinuation(agentSdk, how)),
  ).pipe(
    Effect.ensuring(
      Effect.suspend(() => tellWhatToRemove({ plans: plansWritten(), taskLists: [] })),
    ),
  );
  const checks = yield* Effect.forEach(seen, (each) =>
    Effect.tap(report(continuationHeading[each.how], continuationChecks(each)), () => told(each)),
  );
  yield* passedOrFailed(checks.flat());
});

NodeRuntime.runMain(program);

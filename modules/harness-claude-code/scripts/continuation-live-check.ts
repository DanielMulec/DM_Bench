import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { liveContinuations } from "./continuation-journey.ts";
import type { ContinuationSeen, ConversationMessage } from "./continuation-journey.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import { continuationChecks, continuationHeading } from "./live-checks/continuation.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const asLine = ({ content, role }: ConversationMessage) =>
  `    ${role}: ${JSON.stringify(content)}`;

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
    `  The command's lines at the cut: ${steps.atTheCut.join(", ")}; at the end: ${steps.atTheEnd.join(", ")}`,
  );
  yield* Console.log("  Claude Code's conversation after the cut:");
  for (const message of conversation.afterTheCut) {
    yield* Console.log(asLine(message));
  }
  yield* Console.log("  What came in it after the next start:");
  for (const message of conversation.atTheEnd.slice(conversation.afterTheCut.length)) {
    yield* Console.log(asLine(message));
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
  const seen = yield* liveContinuations(agentSdk).pipe(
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

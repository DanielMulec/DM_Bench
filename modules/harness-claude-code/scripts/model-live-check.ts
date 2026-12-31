/**
 * The live checks of #90 alone against the real Claude Code, as `live-check.ts` runs them among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, tellWhatToRemove, watchPlans } from "./journey.ts";
import {
  liveModelChange,
  modelChange,
  modelChangeHeading,
  modelChecks,
  modelsOfTheSecondAnswer,
  thinkingLevelChecks,
} from "./live-checks/model-change.ts";
import type { ModelChangeRun } from "./live-checks/model-change.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { described } from "./processes.ts";

const told = Effect.fnUntraced(function* (run: ModelChangeRun) {
  yield* Console.log(`  After the first Turn: ${JSON.stringify(run.afterTheFirst)}`);
  yield* Console.log(
    `  While the second answered: ${JSON.stringify(run.result.runningDuringTurn)}`,
  );
  yield* Console.log(
    `  Queries: ${JSON.stringify(run.entries.flatMap((entry) => ("query" in entry ? [entry.query] : [])))}`,
  );
  yield* Console.log(`  Calls answered: ${JSON.stringify(run.answered)}`);
  yield* Console.log(
    `  Models of the second answer: ${JSON.stringify(modelsOfTheSecondAnswer(run.entries))}`,
  );
  for (const left of run.result.leftAfterStop) {
    yield* Console.log(`  Left: ${described(left)}`);
  }
});

const program = Effect.gen(function* () {
  yield* Console.log(`Live check of a changed Model and thinking level, from ${cheapestModel}…`);
  const plansWritten = watchPlans();
  const model = yield* Effect.scoped(liveModelChange(agentSdk, modelChange.model));
  const thinkingLevel = yield* Effect.scoped(liveModelChange(agentSdk, modelChange.thinkingLevel));
  const modelChanged = yield* report(modelChangeHeading.model, modelChecks(model));
  yield* told(model);
  const levelChanged = yield* report(
    modelChangeHeading.thinkingLevel,
    thinkingLevelChecks(thinkingLevel),
  );
  yield* told(thinkingLevel);
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed([...modelChanged, ...levelChanged]);
});

NodeRuntime.runMain(program);

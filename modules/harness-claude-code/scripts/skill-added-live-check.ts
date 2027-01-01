/**
 * The live check of #118 alone against the real Claude Code, as `live-check.ts` runs it among the
 * rest: run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { skillAddedChecks, skillAddedHeading } from "./live-checks/skill-added.ts";
import { described } from "./processes.ts";
import { liveSkillAdded } from "./skill-added-journey.ts";

const program = Effect.gen(function* () {
  yield* Console.log(
    "Live check of a skill added while no Claude Code runs; it takes six minutes…",
  );
  const seen = yield* Effect.scoped(liveSkillAdded(agentSdk));
  const checks = yield* report(skillAddedHeading, skillAddedChecks(seen));
  for (const left of [...seen.leftAfterTheAsking, ...seen.leftAfterStop]) {
    yield* Console.log(`Left: ${described(left)}`);
  }
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);

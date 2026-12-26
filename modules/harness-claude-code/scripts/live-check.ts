/**
 * The live check: `pnpm --filter @dm-bench/harness-claude-code live-check`, run by hand on a
 * Mac where Claude Code is signed in. It sends a tiny task to the real Claude Code on the
 * cheapest Model through a real Host, checks what the Session Record holds afterwards, and
 * checks that no Claude Code process is left after the Host stopped. It is in no hook, not in
 * `pnpm check` and not in CI: CI has no signed-in Claude Code, and a live run can fail for
 * reasons outside the code.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Console, Data, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { cheapestModel, liveJourney } from "./journey.ts";
import type { JourneyResult } from "./journey.ts";

class LiveCheckFailed extends Data.TaggedError("LiveCheckFailed")<{ readonly message: string }> {}

const numberOf = (update: JourneyResult["updates"][number]): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

const checks = (result: JourneyResult): ReadonlyArray<readonly [string, boolean]> => {
  const last = result.updates.at(-1);
  const first = result.updates[0];
  const items = new Map(
    result.updates.flatMap((update) => update.items).map((item) => [item.id, item] as const),
  );
  const turn = last?.turns.find((entry) => entry.end !== null);
  const message = items.get(result.messageId);
  const answers = [...items.values()].filter((item) => item.content._tag === "AnswerText");
  const numbers = result.updates.map(numberOf);
  return [
    ["the stream starts with the whole Session", first?._tag === "WholeSession"],
    [
      "each saved change is numbered one more than the one before",
      numbers.every((number, index) => index === 0 || number === (numbers[index - 1] ?? 0) + 1),
    ],
    [
      "Claude Code took the message under the id its Client made",
      message?.rawId === result.messageId,
    ],
    [
      "the answer's text closed as completed",
      answers.length > 0 &&
        answers.every(
          (item) =>
            item.closing === "completed" &&
            item.content._tag === "AnswerText" &&
            item.content.text.trim().length > 0,
        ),
    ],
    ["the Turn ended as completed", turn?.end?.reason === "completed"],
    [
      "the Turn records its Harness Conversation",
      typeof turn?.conversation.conversationId === "string",
    ],
    ["a Claude Code process ran while the answer streamed", result.runningDuringTurn.length > 0],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};

const program = Effect.gen(function* () {
  // Claude Code's own setting for the Model, so that the check runs on the cheapest one.
  process.env["ANTHROPIC_MODEL"] = cheapestModel;
  yield* Console.log(
    `Live check against the real Claude Code on ${process.env["ANTHROPIC_MODEL"]}…`,
  );
  const result = yield* Effect.scoped(liveJourney(agentSdk, "Reply with the single word ok."));
  const results = checks(result);
  for (const [check, passed] of results) {
    yield* Console.log(`${passed ? "pass" : "FAIL"}  ${check}`);
  }
  if (result.leftAfterStop.length > 0) {
    yield* Console.log(`Left after the Host stopped:\n${result.leftAfterStop.join("\n")}`);
  }
  const failed = results.filter(([, passed]) => !passed).length;
  if (failed > 0) {
    return yield* new LiveCheckFailed({ message: `${failed} of ${results.length} checks failed.` });
  }
  yield* Console.log(`The live check passed: ${results.length} checks.`);
});

NodeRuntime.runMain(program);

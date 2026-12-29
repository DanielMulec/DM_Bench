import { Console, Data, Effect } from "effect";

import type { Check } from "./check.ts";

class LiveCheckFailed extends Data.TaggedError("LiveCheckFailed")<{ readonly message: string }> {}

/** Prints each check of one journey under its title, as passed or failed. */
export const report = Effect.fnUntraced(function* (title: string, results: ReadonlyArray<Check>) {
  yield* Console.log(title);
  for (const [check, passed] of results) {
    yield* Console.log(`${passed ? "pass" : "FAIL"}  ${check}`);
  }
  return results;
});

/** Fails with how many checks failed, or says that the live check passed. */
export const passedOrFailed = (results: ReadonlyArray<Check>) => {
  const failed = results.filter(([, passed]) => !passed).length;
  return failed > 0
    ? Effect.fail(new LiveCheckFailed({ message: `${failed} of ${results.length} checks failed.` }))
    : Console.log(`The live check passed: ${results.length} checks.`);
};

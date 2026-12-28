import { Duration, Effect, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";

const trustLimit = Duration.millis(1500);

/**
 * Has the Harness Adapter record the Working Folder as trusted before the Harness starts there,
 * waiting `trustLimit` at most; a failure and a timeout go to the log, and the Harness starts.
 */
export const recordProjectTrust = (
  adapter: HarnessAdapter,
  workingFolder: string,
): Effect.Effect<void> => {
  const { recordTrust } = adapter;
  if (recordTrust === undefined) {
    return Effect.void;
  }
  return recordTrust(workingFolder).pipe(
    Effect.timeoutOption(trustLimit),
    Effect.flatMap((recorded) =>
      Option.isSome(recorded)
        ? Effect.void
        : Effect.logWarning(
            "Project Trust was not recorded within its limit; the Harness starts all the same.",
            { workingFolder },
          ),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Project Trust was not recorded; the Harness starts all the same.", {
        workingFolder,
        reason: error.message,
      }),
    ),
  );
};

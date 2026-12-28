import { Cause, Duration, Effect, Fiber, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";

const trustLimit = Duration.millis(1500);

/** Runs an effect beside the caller, in a scope that the Host's stop closes. */
export type RunBeside = (effect: Effect.Effect<void>) => Effect.Effect<Fiber.Fiber<void>>;

/**
 * Has the Harness Adapter record the Working Folder as trusted beside the caller, and waits for
 * it `trustLimit` at most, then interrupts it without waiting; a failure and a timeout go to the
 * log, and the caller goes on to start the Harness.
 */
export const recordProjectTrust = (
  adapter: HarnessAdapter,
  workingFolder: string,
  beside: RunBeside,
): Effect.Effect<void> => {
  const { recordTrust } = adapter;
  if (recordTrust === undefined) {
    return Effect.void;
  }
  const recording = Effect.suspend(() => recordTrust(workingFolder)).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Project Trust was not recorded; the Harness starts all the same.", {
            workingFolder,
            reason: Option.match(Cause.findErrorOption(cause), {
              onNone: () => Cause.pretty(cause),
              onSome: (error) => error.message,
            }),
          }),
    ),
  );
  return Effect.flatMap(beside(recording), (fiber) =>
    Fiber.await(fiber).pipe(
      Effect.timeoutOption(trustLimit),
      Effect.flatMap((ended) =>
        Option.isSome(ended)
          ? Effect.void
          : Effect.andThen(
              beside(Fiber.interrupt(fiber)),
              Effect.logWarning(
                "Project Trust was not recorded within its limit; the Harness starts all the same.",
                { workingFolder },
              ),
            ),
      ),
    ),
  );
};

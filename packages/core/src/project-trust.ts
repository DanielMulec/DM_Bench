import { Cause, Duration, Effect, Fiber, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";

const trustLimit = Duration.millis(1500);

export type ProjectTrustOn = (
  workingFolder: string,
) => Effect.Effect<boolean, { readonly message: string }>;

export type RunBeside = (effect: Effect.Effect<void>) => Effect.Effect<Fiber.Fiber<void>>;

const reasonOf = (cause: Cause.Cause<{ readonly message: string }>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => Cause.pretty(cause),
    onSome: (error) => error.message,
  });

const recordWithinLimit = (
  recordTrust: NonNullable<HarnessAdapter["recordTrust"]>,
  workingFolder: string,
  beside: RunBeside,
): Effect.Effect<void> => {
  const recording = Effect.suspend(() => recordTrust(workingFolder)).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Project Trust was not recorded; the Harness starts all the same.", {
            workingFolder,
            reason: reasonOf(cause),
          }),
    ),
  );
  return Effect.acquireUseRelease(
    beside(recording),
    (fiber) =>
      Fiber.await(fiber).pipe(
        Effect.timeoutOption(trustLimit),
        Effect.flatMap((ended) =>
          Option.isSome(ended)
            ? Effect.void
            : Effect.logWarning(
                "Project Trust was not recorded within its limit; the Harness starts all the same.",
                { workingFolder },
              ),
        ),
      ),
    (fiber) => Effect.sync(() => fiber.interruptUnsafe()),
  );
};

export const recordProjectTrust = (
  adapter: HarnessAdapter,
  workingFolder: string,
  beside: RunBeside,
  switchedOn: ProjectTrustOn,
): Effect.Effect<void> => {
  const { recordTrust } = adapter;
  if (recordTrust === undefined) {
    return Effect.void;
  }
  const on = switchedOn(workingFolder).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.as(
            Effect.logWarning(
              "The switches for Project Trust could not be read, so nothing is recorded; the Harness starts all the same.",
              { workingFolder, reason: reasonOf(cause) },
            ),
            false,
          ),
    ),
  );
  return Effect.flatMap(on, (yes) =>
    yes ? recordWithinLimit(recordTrust, workingFolder, beside) : Effect.void,
  );
};

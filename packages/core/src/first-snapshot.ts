import { Effect, Option } from "effect";

import type { SnapshotOutcome } from "./shapes.ts";

export const capturingOnce = (
  capture: Effect.Effect<Option.Option<SnapshotOutcome>>,
  take: (taken: Option.Option<SnapshotOutcome>) => Effect.Effect<void>,
) => {
  let begun = false;
  return (known: SnapshotOutcome | null): Effect.Effect<void> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const first = !begun;
        begun = true;
        if (!first) {
          return Effect.void;
        }
        return known === null ? Effect.flatMap(capture, take) : take(Option.some(known));
      }),
    );
};

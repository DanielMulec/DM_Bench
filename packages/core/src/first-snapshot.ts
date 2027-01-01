import { Effect } from "effect";
import type { Option } from "effect";

import type { SnapshotOutcome } from "./shapes.ts";

export const capturingOnce = (
  capture: (after: Effect.Effect<void>) => Effect.Effect<Option.Option<SnapshotOutcome>>,
  take: (taken: Option.Option<SnapshotOutcome>) => Effect.Effect<void>,
) => {
  let begun = false;
  return (after: Effect.Effect<void>): Effect.Effect<void> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const first = !begun;
        begun = true;
        return first ? Effect.flatMap(capture(after), take) : Effect.void;
      }),
    );
};

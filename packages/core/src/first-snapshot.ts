import { Effect } from "effect";
import type { Option } from "effect";

import type { SnapshotOutcome, SnapshotTaken } from "./shapes.ts";

export const capturingOnce = (
  capture: (earlier: SnapshotTaken | null) => Effect.Effect<Option.Option<SnapshotOutcome>>,
  take: (taken: Option.Option<SnapshotOutcome>) => Effect.Effect<void>,
) => {
  let begun = false;
  return (earlier: SnapshotTaken | null): Effect.Effect<void> =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const first = !begun;
        begun = true;
        return first ? Effect.flatMap(capture(earlier), take) : Effect.void;
      }),
    );
};

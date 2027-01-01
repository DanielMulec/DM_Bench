import { Effect } from "effect";

import { secondIsWorthTrying } from "./snapshots.ts";
import type { TurnEnding, TurnToRecord } from "./started-turn.ts";
import type { TurnWrite } from "./session-records/changes.ts";

export const endOnceHeldUp = (held: TurnEnding, stopping: boolean): TurnEnding =>
  stopping
    ? { reason: "interrupted", message: null, stopReason: null, usage: null }
    : { ...held, usage: null };

export const failedUnexplained = ({
  end,
}: {
  readonly end: Pick<NonNullable<TurnWrite["end"]>, "reason" | "stopReason"> | null;
}): boolean => end?.reason === "failed" && end.stopReason === null;

export const followingItsEnd = (
  { onceOver, oweSecondSnapshot }: Pick<TurnToRecord, "onceOver" | "oweSecondSnapshot">,
  { snapshots }: Pick<TurnWrite, "snapshots">,
  mayStartAgain: boolean,
): Effect.Effect<void> =>
  Effect.andThen(
    secondIsWorthTrying(snapshots?.before) ? oweSecondSnapshot : Effect.void,
    mayStartAgain ? Effect.void : onceOver,
  );

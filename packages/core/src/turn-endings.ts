import { Effect } from "effect";

import { secondIsWorthTrying } from "./snapshots.ts";
import type { TurnEnding, TurnToRecord } from "./started-turn.ts";
import type { TurnWrite } from "./session-records/changes.ts";

/** How a Turn ends whose completed end was held up, as a message sent into it was untaken. */
export const endOnceHeldUp = (held: TurnEnding, stopping: boolean): TurnEnding =>
  stopping
    ? { reason: "interrupted", message: null, stopReason: null, usage: null }
    : { ...held, usage: null };

/** Whether the Turn failed for no reason known that the next one would meet again. */
export const failedUnexplained = ({
  end,
}: {
  readonly end: Pick<NonNullable<TurnWrite["end"]>, "reason" | "stopReason"> | null;
}): boolean => end?.reason === "failed" && end.stopReason === null;

/** What follows from a Turn's end, in the transaction that saves it. */
export const followingItsEnd = (
  { onceOver, oweSecondSnapshot }: Pick<TurnToRecord, "onceOver" | "oweSecondSnapshot">,
  { snapshots }: Pick<TurnWrite, "snapshots">,
  mayStartAgain: boolean,
): Effect.Effect<void> =>
  Effect.andThen(
    secondIsWorthTrying(snapshots?.before) ? oweSecondSnapshot : Effect.void,
    mayStartAgain ? Effect.void : onceOver,
  );

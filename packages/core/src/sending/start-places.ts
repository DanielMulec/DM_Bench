import { Deferred, Effect } from "effect";

import type { SessionId } from "../shapes.ts";

/** The start of a Session's continuation, by when its Turn was cut, in milliseconds since 1970. */
export interface CutSession {
  readonly sessionId: SessionId;
  readonly cutAt: number;
}

interface InLine extends CutSession {
  /** Done as it gets a place; null while it is only expected. */
  goes: Deferred.Deferred<void> | null;
}

/**
 * The places for continuations that start at once, over all Sessions. The one cut first goes first,
 * also before one that came earlier: those the Host's start owes are `expect`ed before any comes, and
 * one that will not come is expected no more. `within` a place a start runs, which frees it as it is over.
 */
export const makeStartPlaces = (places: number) => {
  const line: Array<InLine> = [];
  let taken = 0;

  const join = (one: InLine) => {
    const behind = line.findIndex(({ cutAt }) => cutAt > one.cutAt);
    line.splice(behind === -1 ? line.length : behind, 0, one);
  };

  const leave = (left: (one: InLine) => boolean) => {
    const at = line.findIndex(left);
    if (at !== -1) {
      line.splice(at, 1);
    }
  };

  const fill = () => {
    for (const { goes, sessionId } of line.slice(0, Math.max(0, places - taken))) {
      if (goes !== null) {
        leave((one) => one.sessionId === sessionId);
        taken += 1;
        Deferred.doneUnsafe(goes, Effect.void);
      }
    }
  };

  const comes = ({ cutAt, sessionId }: CutSession) => {
    const goes = Deferred.makeUnsafe<void>();
    leave((one) => one.sessionId === sessionId);
    join({ sessionId, cutAt, goes });
    fill();
    return goes;
  };

  const waitForAPlace = (cut: CutSession) =>
    Effect.suspend(() => {
      const goes = comes(cut);
      return Deferred.await(goes).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (Deferred.isDoneUnsafe(goes)) {
              taken -= 1;
            } else {
              leave((one) => one.goes === goes);
            }
            fill();
          }),
        ),
      );
    });

  return {
    expect: (cuts: ReadonlyArray<CutSession>) => {
      for (const cut of cuts) {
        join({ ...cut, goes: null });
      }
    },
    expectNoMore: (sessionId: SessionId) =>
      Effect.sync(() => {
        leave((one) => one.sessionId === sessionId && one.goes === null);
        fill();
      }),
    within: <A, E>(cut: CutSession, start: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      Effect.acquireUseRelease(
        Effect.interruptible(waitForAPlace(cut)),
        () => start,
        () =>
          Effect.sync(() => {
            taken -= 1;
            fill();
          }),
      ),
  };
};

export type StartPlaces = ReturnType<typeof makeStartPlaces>;

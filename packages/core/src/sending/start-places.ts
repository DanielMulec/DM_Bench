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
 * The places for continuations that start at once, over all Sessions. The one cut first goes first, and
 * none goes past one cut before it that is `expect`ed and has not come, or is not `expectNoMore`. A start
 * runs `within` a place, which is free again as the start is over, or before that by `free`.
 */
export const makeStartPlaces = (places: number) => {
  const line: Array<InLine> = [];
  const starting = new Set<SessionId>();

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
    for (let next = line[0]; next !== undefined && next.goes !== null; next = line[0]) {
      if (starting.size >= places) {
        return;
      }
      line.shift();
      starting.add(next.sessionId);
      Deferred.doneUnsafe(next.goes, Effect.void);
    }
  };

  const comes = ({ cutAt, sessionId }: CutSession) => {
    const goes = Deferred.makeUnsafe<void>();
    leave((one) => one.sessionId === sessionId);
    join({ sessionId, cutAt, goes });
    fill();
    return goes;
  };

  const free = (sessionId: SessionId) =>
    Effect.sync(() => {
      starting.delete(sessionId);
      fill();
    });

  const waitForAPlace = (cut: CutSession) =>
    Effect.suspend(() => {
      const goes = comes(cut);
      return Deferred.await(goes).pipe(
        Effect.onInterrupt(() =>
          Effect.suspend(() => {
            leave((one) => one.goes === goes);
            return Deferred.isDoneUnsafe(goes) ? free(cut.sessionId) : Effect.sync(fill);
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
        () => free(cut.sessionId),
      ),
    free,
  };
};

export type StartPlaces = ReturnType<typeof makeStartPlaces>;

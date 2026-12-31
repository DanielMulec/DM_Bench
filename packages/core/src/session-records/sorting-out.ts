import { Effect, Option } from "effect";

import type { OwedWork } from "../owed-work.ts";
import type { SessionId, Turn } from "../shapes.ts";
import type { cutTurnStatements, ToContinue } from "./cut-turns.ts";
import type { leftOpenStatements } from "./left-open.ts";

/** What the Host's start owes for a Session it sorts out, in the transaction that does. */
export interface OwedAtTheStart {
  /** The second Snapshots of the Turns it ended. */
  readonly secondSnapshots: (
    sessionId: SessionId,
    ended: ReadonlyArray<Turn>,
  ) => Effect.Effect<void>;
  /** The continuation of the Turn that the last run was cut in. */
  readonly continuation: (sessionId: SessionId, toContinue: ToContinue) => Effect.Effect<void>;
}

/**
 * Per Session, in one transaction: holds the queue, ends the open Turns at the latest of start, last change
 * and just after last seen, owes what follows, cancels lost owed work. What was never handed over waits first,
 * hidden with a Turn of it alone; after the user's Stop where it was sent, or in the Turn if it started that.
 */
export const sortingOut = (
  leftOpen: ReturnType<typeof leftOpenStatements>,
  cutTurns: ReturnType<typeof cutTurnStatements>,
  owedWork: OwedWork["Service"],
) =>
  Effect.fnUntraced(function* (sessionId: SessionId, owes: OwedAtTheStart, afterACrash: boolean) {
    const [change, toContinue] = yield* cutTurns.aroundTheClose(
      sessionId,
      afterACrash,
      leftOpen.closeSession(sessionId),
    );
    if (Option.isSome(change)) {
      yield* owes.secondSnapshots(sessionId, change.value.turns);
    }
    yield* owes.continuation(sessionId, toContinue);
    yield* owedWork.cancelLost(sessionId);
    return change;
  });

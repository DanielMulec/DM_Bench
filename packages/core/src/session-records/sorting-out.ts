import { Effect, Option } from "effect";

import type { OwedWork } from "../owed-work.ts";
import type { SessionId, Turn } from "../shapes.ts";
import type { cutTurnStatements, ToContinue } from "./cut-turns.ts";
import type { leftOpenStatements } from "./left-open.ts";

/** What the Host's start owes for the Sessions it sorts out, each in the transaction that does. */
export interface OwedAtTheStart {
  readonly secondSnapshots: (
    sessionId: SessionId,
    ended: ReadonlyArray<Turn>,
  ) => Effect.Effect<void>;
  /** The Sessions that the last run still owed a continuation. */
  readonly sessionsToGoOn: Effect.Effect<ReadonlyArray<SessionId>>;
  readonly continuation: (sessionId: SessionId, toContinue: ToContinue) => Effect.Effect<void>;
}

/**
 * Per Session, in one transaction: holds the queue, ends open Turns at the latest of start, last change and just after
 * last seen, owes what follows, cancels lost owed work; a question stays open but after a Stop. What was never handed
 * over waits first, hidden with a Turn of it alone; after a Stop where it was sent, or in its own Turn.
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

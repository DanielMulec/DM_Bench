import { Cause, Clock, Duration, Effect, Exit } from "effect";

import type { Database } from "../database/database.ts";
import type { SessionId } from "../shapes.ts";
import type { OwedPiece, OwedWorkKind } from "./kinds.ts";

const triesInAll = 5;
const firstWait = Duration.millis(100);
const longestWait = Duration.seconds(30);

const triesOf = (kind: OwedWorkKind, piece: string): Effect.Effect<number> =>
  kind.atHostStart === "takenUpAgain"
    ? (kind.triesInAll?.(piece) ?? Effect.succeed(triesInAll))
    : Effect.succeed(1);

const waitAfter = (tries: number): Duration.Duration =>
  Duration.min(Duration.times(firstWait, 2 ** (tries - 1)), longestWait);

export interface OwedRow {
  readonly id: number;
  readonly kind: string;
  /** When its next try may begin, in milliseconds on Effect's clock; null for at once. */
  readonly available_at: number | null;
}

interface TakenUpRow extends OwedRow {
  /** When this run of the Host took it up, before any wait of it, in milliseconds on Effect's clock. */
  readonly takenUpAt: number;
}

interface FailedTry {
  readonly cause: Cause.Cause<unknown>;
  readonly at: number;
}

const untilAvailable = ({ available_at }: OwedRow, kind: OwedWorkKind) =>
  available_at === null
    ? Effect.void
    : Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.sleep(
          Duration.min(
            Duration.millis(Math.max(0, available_at - now)),
            kind.longestWait ?? longestWait,
          ),
        ),
      );

/**
 * Carries out a piece on the list as its kind says: each try is counted before it begins, one that fails is
 * tried again after a wait, and once all have failed the piece is given up. It answers what is owed next.
 */
export const carryingOut = (sql: Database["Service"], kinds: ReadonlyMap<string, OwedWorkKind>) => {
  const countTheTryAhead = ({ id }: OwedRow, triesAtMost: number) =>
    sql<{ readonly tries: number; readonly piece: string }>`
      UPDATE owed_work SET tries = tries + 1, available_at = NULL
      WHERE id = ${id} AND tries < ${triesAtMost} RETURNING tries, piece`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.orDie,
    );

  const waitForTheNextTry = Effect.fnUntraced(function* ({ id }: OwedRow, tries: number) {
    const wait = waitAfter(tries);
    const availableAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(wait);
    yield* Effect.orDie(sql`UPDATE owed_work SET available_at = ${availableAt} WHERE id = ${id}`);
    yield* Effect.sleep(wait);
  });

  const listedAt = ({ id }: OwedRow) =>
    sql<{ readonly piece: string }>`SELECT piece FROM owed_work WHERE id = ${id}`.pipe(
      Effect.map((rows) => rows[0]?.piece),
      Effect.orDie,
    );

  const giveUpWhereListed = Effect.fnUntraced(function* (
    kind: OwedWorkKind,
    sessionId: SessionId,
    row: TakenUpRow,
    lastFailure: FailedTry | null,
  ): Effect.fn.Return<OwedPiece | void> {
    const listed = yield* listedAt(row);
    if (listed === undefined) {
      return undefined;
    }
    yield* Effect.logWarning("A piece of owed work failed.", row.kind, lastFailure?.cause);
    const lastTryOver = lastFailure?.at ?? row.takenUpAt;
    const settled = yield* Effect.exit(
      Effect.suspend(() => kind.onGivenUp?.(sessionId, listed, lastTryOver) ?? Effect.void),
    );
    if (Exit.isSuccess(settled)) {
      return settled.value === undefined
        ? undefined
        : yield* carryOutInItsPlace(sessionId, row, settled.value);
    }
    if (Cause.hasInterruptsOnly(settled.cause)) {
      return yield* Effect.interrupt;
    }
    yield* Effect.logWarning("Given up owed work was not settled.", row.kind, settled.cause);
    return undefined;
  });

  const carryOutInItsPlace = (
    sessionId: SessionId,
    { id }: OwedRow,
    { availableAt, kind, saved }: OwedPiece,
  ): Effect.Effect<OwedPiece | void> =>
    sql`UPDATE owed_work SET kind = ${kind}, piece = ${saved}, tries = 0,
          available_at = ${availableAt ?? null}
        WHERE id = ${id}`.pipe(
      Effect.orDie,
      Effect.andThen(
        Effect.suspend(() => carryOut(sessionId, { id, kind, available_at: availableAt ?? null })),
      ),
    );

  const oneMoreTry = Effect.fnUntraced(function* (
    kind: OwedWorkKind,
    sessionId: SessionId,
    row: OwedRow,
  ) {
    const listed = yield* listedAt(row);
    if (listed === undefined) {
      return undefined;
    }
    const triesAtMost = yield* triesOf(kind, listed);
    const aTry = Effect.gen(function* () {
      const next = yield* countTheTryAhead(row, triesAtMost);
      if (next === undefined) {
        return undefined;
      }
      const { piece, tries } = next;
      const isLast = tries >= triesAtMost;
      const ended = yield* Effect.exit(
        Effect.suspend(() => kind.carryOut(sessionId, piece, isLast)),
      );
      return { ended, isLast, tries };
    });
    return yield* kind.onceThereIsRoom?.(sessionId, listed, aTry) ?? aTry;
  });

  const tryUntilDone = Effect.fnUntraced(function* (
    kind: OwedWorkKind,
    sessionId: SessionId,
    row: TakenUpRow,
    lastFailure: FailedTry | null = null,
  ): Effect.fn.Return<OwedPiece | void> {
    const tried = yield* oneMoreTry(kind, sessionId, row);
    if (tried === undefined) {
      return yield* giveUpWhereListed(kind, sessionId, row, lastFailure);
    }
    const { ended, isLast, tries } = tried;
    return Exit.isSuccess(ended)
      ? ended.value
      : yield* afterAFailedTry(kind, sessionId, row, { tries, isLast, cause: ended.cause });
  });

  const afterAFailedTry = Effect.fnUntraced(function* (
    kind: OwedWorkKind,
    sessionId: SessionId,
    row: TakenUpRow,
    {
      cause,
      isLast,
      tries,
    }: {
      readonly tries: number;
      readonly isLast: boolean;
      readonly cause: Cause.Cause<unknown>;
    },
  ): Effect.fn.Return<OwedPiece | void> {
    if (Cause.hasInterruptsOnly(cause)) {
      return yield* Effect.interrupt;
    }
    const failed = { cause, at: yield* Clock.currentTimeMillis };
    if (isLast) {
      return yield* giveUpWhereListed(kind, sessionId, row, failed);
    }
    yield* Effect.logWarning("Owed work failed and is tried again.", row.kind, cause);
    yield* waitForTheNextTry(row, tries);
    return yield* tryUntilDone(kind, sessionId, row, failed);
  });

  const carryOut = (sessionId: SessionId, row: OwedRow): Effect.Effect<OwedPiece | void> => {
    const kind = kinds.get(row.kind);
    return kind === undefined
      ? Effect.logWarning("Owed work of a kind the Host does not have was dropped.", row.kind)
      : Effect.flatMap(Clock.currentTimeMillis, (takenUpAt) =>
          Effect.andThen(
            untilAvailable(row, kind),
            tryUntilDone(kind, sessionId, { ...row, takenUpAt }),
          ),
        );
  };

  return carryOut;
};

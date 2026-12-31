import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  FiberSet,
  Layer,
  Semaphore,
} from "effect";
import type { Fiber } from "effect";

import { Database } from "./database/database.ts";
import type { OwedPiece, OwedWorkKind, SavedPiece } from "./owed-work/kinds.ts";
import type { SessionId } from "./shapes.ts";

const triesInAll = 5;
const firstWait = Duration.millis(100);
const longestWait = Duration.seconds(30);

const triesOf = ({ atHostStart }: OwedWorkKind): number =>
  atHostStart === "takenUpAgain" ? triesInAll : 1;

const waitAfter = (tries: number): Duration.Duration =>
  Duration.min(Duration.times(firstWait, 2 ** (tries - 1)), longestWait);

interface OwedRow {
  readonly id: number;
  readonly kind: string;
  /** When its next try may begin, in milliseconds on Effect's clock, after one that failed; else null. */
  readonly available_at: number | null;
}

const waitLeftFromBefore = ({ available_at }: OwedRow) =>
  available_at === null
    ? Effect.void
    : Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.sleep(Duration.min(Duration.millis(Math.max(0, available_at - now)), longestWait)),
      );

interface UnderWay {
  readonly row: OwedRow;
  fiber: Fiber.Fiber<void> | null;
}

/**
 * The one list of the work the Host owes, in the Core's database (ADR 0024). Within a Session its
 * worker carries out one piece at a time, the oldest first, apart from what a kind says of itself; no
 * Session waits for another's. Work safe to repeat that fails is tried up to `triesInAll` times.
 */
export class OwedWork extends Context.Service<
  OwedWork,
  {
    /** Adds a kind, before the Host takes the list up. */
    readonly add: (kind: OwedWorkKind) => Effect.Effect<void>;
    /** Puts a piece on the list, inside the transaction that saves the change it follows from. */
    readonly owe: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<void>;
    /** As `owe`, at the list's end and in place of the same piece where the list still holds it. */
    readonly oweAnew: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<void>;
    /** As `owe`, unless the Session's list holds the same piece. */
    readonly oweOnce: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<void>;
    /** Takes the Session's pieces of a kind off the list, inside a transaction, before it is taken up. */
    readonly drop: (sessionId: SessionId, kind: string) => Effect.Effect<void>;
    /** Whether the piece is the oldest of its kind that the Session's list holds. */
    readonly isNext: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<boolean>;
    /** Keeps how far a piece has come: each try from now on is handed `by`, also after a restart. */
    readonly replace: (
      sessionId: SessionId,
      piece: OwedPiece,
      by: OwedPiece,
    ) => Effect.Effect<void>;
    /**
     * Waits until the Session's list holds no piece of the kind and runs `then` in one step with the
     * look that finds none, so that none is begun in between.
     */
    readonly onceNoneOf: (
      sessionId: SessionId,
      kind: string,
      then: Effect.Effect<void>,
    ) => Effect.Effect<void>;
    /** Has the worker carry out what the Session's list holds, once that is saved. */
    readonly wake: (sessionId: SessionId) => Effect.Effect<void>;
    /**
     * Ends what is under way for pieces that left the list otherwise than by being done, as a delete
     * removes its Session's: what the Session owes after it waits for none of them.
     */
    readonly endRemoved: (sessionId: SessionId) => Effect.Effect<void>;
    /** The Sessions whose list holds work of a kind that is cancelled at the Host's next start. */
    readonly sessionsWithLost: Effect.Effect<ReadonlyArray<SessionId>>;
    /** Cancels that work of the Session, inside the transaction that sorts out its last run. */
    readonly cancelLost: (sessionId: SessionId) => Effect.Effect<void>;
    /** Carries out what the last run of the Host left on the list, once what is lost of it is cancelled. */
    readonly takeUp: Effect.Effect<void>;
  }
>()("dm-bench/core/OwedWork") {
  static readonly layer = (ofModules: ReadonlyArray<OwedWorkKind>) =>
    Layer.effect(
      OwedWork,
      Effect.gen(function* () {
        const sql = yield* Database;
        const working = yield* FiberSet.make<void>();
        const looking = yield* Semaphore.make(1);
        const kinds = new Map<string, OwedWorkKind>();
        const underWay = new Map<SessionId, Map<number, UnderWay>>();
        const nextToLeave = new Map<SessionId, Deferred.Deferred<void>>();

        const add = (kind: OwedWorkKind) =>
          Effect.suspend(() => {
            if (kinds.has(kind.name)) {
              return Effect.die(new Error(`Two kinds of owed work are named ${kind.name}.`));
            }
            kinds.set(kind.name, kind);
            return Effect.void;
          });
        yield* Effect.forEach(ofModules, add, { discard: true });

        const oneAtATime = (row: OwedRow) => kinds.get(row.kind)?.besideTheRest !== true;
        const waitsBehind = (
          row: OwedRow,
          before: OwedRow,
          passes: ReadonlyArray<string>,
        ): boolean =>
          oneAtATime(row)
            ? oneAtATime(before) && !passes.includes(before.kind)
            : row.kind === before.kind;
        const passesOf = (sessionId: SessionId, row: OwedRow, younger: ReadonlyArray<OwedRow>) =>
          [
            row,
            ...younger.filter(({ kind }) => kinds.get(kind)?.takesAlong?.includes(row.kind)),
          ].flatMap(({ kind }) => kinds.get(kind)?.passes?.(sessionId) ?? []);

        const owe = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql`INSERT INTO owed_work (session_id, kind, piece)
              VALUES (${sessionId}, ${kind}, ${saved})`.pipe(Effect.asVoid, Effect.orDie);

        const oweAnew = (sessionId: SessionId, piece: OwedPiece) =>
          sql`DELETE FROM owed_work WHERE session_id = ${sessionId} AND kind = ${piece.kind}
              AND piece = ${piece.saved}`.pipe(Effect.orDie, Effect.andThen(owe(sessionId, piece)));

        const oweOnce = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql`INSERT INTO owed_work (session_id, kind, piece)
              SELECT ${sessionId}, ${kind}, ${saved}
              WHERE NOT EXISTS (SELECT 1 FROM owed_work WHERE session_id = ${sessionId}
                AND kind = ${kind} AND piece = ${saved})`.pipe(Effect.asVoid, Effect.orDie);

        const drop = (sessionId: SessionId, kind: string) =>
          sql`DELETE FROM owed_work WHERE session_id = ${sessionId} AND kind = ${kind}`.pipe(
            Effect.asVoid,
            Effect.orDie,
          );

        const replace = (sessionId: SessionId, { kind, saved }: OwedPiece, by: OwedPiece) =>
          sql`UPDATE owed_work SET piece = ${by.saved} WHERE session_id = ${sessionId}
              AND kind = ${kind} AND piece = ${saved}`.pipe(Effect.asVoid, Effect.orDie);

        const countTheTryAhead = ({ id }: OwedRow, kind: OwedWorkKind) =>
          sql<{ readonly tries: number; readonly piece: string }>`
            UPDATE owed_work SET tries = tries + 1, available_at = NULL
            WHERE id = ${id} AND tries < ${triesOf(kind)} RETURNING tries, piece`.pipe(
            Effect.map((rows) => rows[0]),
            Effect.orDie,
          );

        const waitForTheNextTry = Effect.fnUntraced(function* ({ id }: OwedRow, tries: number) {
          const wait = waitAfter(tries);
          const availableAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(wait);
          yield* Effect.orDie(
            sql`UPDATE owed_work SET available_at = ${availableAt} WHERE id = ${id}`,
          );
          yield* Effect.sleep(wait);
        });

        const giveUpWhereListed = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
          lastFailure: Cause.Cause<unknown> | null,
        ): Effect.fn.Return<OwedPiece | void> {
          const [listed] = yield* Effect.orDie(
            sql<{ readonly piece: string }>`SELECT piece FROM owed_work WHERE id = ${row.id}`,
          );
          if (listed === undefined) {
            return undefined;
          }
          yield* Effect.logWarning("A piece of owed work failed.", row.kind, lastFailure);
          const settled = yield* Effect.exit(
            Effect.suspend(() => kind.onGivenUp?.(sessionId, listed.piece) ?? Effect.void),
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
          { kind, saved }: OwedPiece,
        ): Effect.Effect<OwedPiece | void> =>
          sql`UPDATE owed_work SET kind = ${kind}, piece = ${saved}, tries = 0, available_at = NULL
              WHERE id = ${id}`.pipe(
            Effect.orDie,
            Effect.andThen(
              Effect.suspend(() => carryOut(sessionId, { id, kind, available_at: null })),
            ),
          );

        const tryUntilDone = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
          lastFailure: Cause.Cause<unknown> | null = null,
        ): Effect.fn.Return<OwedPiece | void> {
          const next = yield* countTheTryAhead(row, kind);
          if (next === undefined) {
            return yield* giveUpWhereListed(kind, sessionId, row, lastFailure);
          }
          const { piece, tries } = next;
          const tried = yield* Effect.exit(
            Effect.suspend(() => kind.carryOut(sessionId, piece, tries >= triesOf(kind))),
          );
          return Exit.isSuccess(tried)
            ? tried.value
            : yield* afterAFailedTry(kind, sessionId, row, { tries, cause: tried.cause });
        });

        const afterAFailedTry = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
          { cause, tries }: { readonly tries: number; readonly cause: Cause.Cause<unknown> },
        ): Effect.fn.Return<OwedPiece | void> {
          if (Cause.hasInterruptsOnly(cause)) {
            return yield* Effect.interrupt;
          }
          if (tries >= triesOf(kind)) {
            return yield* giveUpWhereListed(kind, sessionId, row, cause);
          }
          yield* Effect.logWarning("Owed work failed and is tried again.", row.kind, cause);
          yield* waitForTheNextTry(row, tries);
          return yield* tryUntilDone(kind, sessionId, row, cause);
        });

        const carryOut = (sessionId: SessionId, row: OwedRow): Effect.Effect<OwedPiece | void> => {
          const kind = kinds.get(row.kind);
          return kind === undefined
            ? Effect.logWarning("Owed work of a kind the Host does not have was dropped.", row.kind)
            : Effect.andThen(waitLeftFromBefore(row), tryUntilDone(kind, sessionId, row));
        };

        const noLongerUnderWay = (sessionId: SessionId, piece: UnderWay) => {
          const pieces = underWay.get(sessionId);
          if (pieces?.get(piece.row.id) === piece) {
            pieces.delete(piece.row.id);
            if (pieces.size === 0) {
              underWay.delete(sessionId);
            }
          }
        };

        const onePieceLeft = (sessionId: SessionId) => {
          const left = nextToLeave.get(sessionId);
          nextToLeave.delete(sessionId);
          if (left !== undefined) {
            Deferred.doneUnsafe(left, Effect.void);
          }
        };

        const leavesTheList = ({ id }: OwedRow, sessionId: SessionId, next: OwedPiece | void) =>
          sql`DELETE FROM owed_work WHERE id = ${id} RETURNING id`.pipe(
            Effect.flatMap((left) =>
              next === undefined || left.length === 0 ? Effect.void : oweOnce(sessionId, next),
            ),
            sql.withTransaction,
            Effect.orDie,
          );

        // A piece leaves the list, and `underWay`, under the permit that a look at both has: a look
        // that found it on the list and no longer under way would begin it twice (#102).
        const retire = (
          sessionId: SessionId,
          { row }: UnderWay,
          next: OwedPiece | void,
          isOver: Effect.Effect<void>,
        ) =>
          looking.withPermit(
            Effect.uninterruptible(
              leavesTheList(row, sessionId, next).pipe(
                Effect.andThen(isOver),
                Effect.andThen(Effect.sync(() => onePieceLeft(sessionId))),
                Effect.andThen(beginWhatWaitsForNone(sessionId)),
              ),
            ),
          );

        const begin = (sessionId: SessionId, row: OwedRow): Effect.Effect<void> => {
          const piece: UnderWay = { row, fiber: null };
          const pieces = underWay.get(sessionId) ?? new Map<number, UnderWay>();
          pieces.set(row.id, piece);
          underWay.set(sessionId, pieces);
          const isOver = Effect.sync(() => noLongerUnderWay(sessionId, piece));
          const carried = carryOut(sessionId, row).pipe(
            Effect.flatMap((next) => retire(sessionId, piece, next, isOver)),
            Effect.ensuring(isOver),
          );
          return Effect.map(FiberSet.run(working, Effect.interruptible(carried)), (fiber) => {
            piece.fiber = fiber;
          });
        };

        const listOf = (sessionId: SessionId) =>
          Effect.orDie(
            sql<OwedRow>`SELECT id, kind, available_at FROM owed_work
                         WHERE session_id = ${sessionId} ORDER BY id`,
          );

        const beginWhatWaitsForNone = (sessionId: SessionId): Effect.Effect<void> =>
          Effect.gen(function* () {
            const listed = yield* listOf(sessionId);
            const before = [...(underWay.get(sessionId)?.values() ?? [])].map(({ row }) => row);
            const begun = new Set(before.map(({ id }) => id));
            for (const [place, row] of listed.entries()) {
              if (begun.has(row.id) || kinds.get(row.kind)?.isDue?.(sessionId) === false) {
                continue;
              }
              const passes = passesOf(sessionId, row, listed.slice(place + 1));
              if (!before.some((earlier) => waitsBehind(row, earlier, passes))) {
                yield* begin(sessionId, row);
              }
              before.push(row);
            }
          });

        const look = (sessionId: SessionId) =>
          looking.withPermit(Effect.uninterruptible(beginWhatWaitsForNone(sessionId)));

        const wake = (sessionId: SessionId) =>
          Effect.asVoid(FiberSet.run(working, Effect.interruptible(look(sessionId))));

        const endRemoved = (sessionId: SessionId) =>
          looking.withPermit(
            Effect.map(listOf(sessionId), (listed) => {
              const left = new Set(listed.map(({ id }) => id));
              for (const piece of underWay.get(sessionId)?.values() ?? []) {
                if (!left.has(piece.row.id)) {
                  noLongerUnderWay(sessionId, piece);
                  piece.fiber?.interruptUnsafe();
                }
              }
              onePieceLeft(sessionId);
            }),
          );

        const thenOrWhatToWaitFor = (
          sessionId: SessionId,
          kind: string,
          then: Effect.Effect<void>,
        ): Effect.Effect<Deferred.Deferred<void> | undefined> =>
          looking.withPermit(
            Effect.uninterruptible(
              Effect.flatMap(listOf(sessionId), (listed) => {
                if (!listed.some((row) => row.kind === kind)) {
                  return Effect.as(then, undefined);
                }
                const left = nextToLeave.get(sessionId) ?? Deferred.makeUnsafe<void>();
                nextToLeave.set(sessionId, left);
                return Effect.succeed(left);
              }),
            ),
          );

        const onceNoneOf = Effect.fnUntraced(function* (
          sessionId: SessionId,
          kind: string,
          then: Effect.Effect<void>,
        ) {
          for (;;) {
            const left = yield* thenOrWhatToWaitFor(sessionId, kind, then);
            if (left === undefined) {
              return;
            }
            yield* Deferred.await(left);
          }
        });

        const isNext = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql<{ readonly piece: string }>`
            SELECT piece FROM owed_work WHERE session_id = ${sessionId} AND kind = ${kind}
            ORDER BY id LIMIT 1`.pipe(
            Effect.map((rows) => rows[0]?.piece === saved),
            Effect.orDie,
          );

        const lostKinds = () =>
          [...kinds.values()].filter(({ atHostStart }) => atHostStart === "cancelled");

        const sessionsWithLost = Effect.suspend(
          () => sql<{ readonly session_id: SessionId }>`
            SELECT DISTINCT session_id FROM owed_work
            WHERE kind IN ${sql.in(lostKinds().map(({ name }) => name))}`,
        ).pipe(
          Effect.map((rows) => rows.map(({ session_id }) => session_id)),
          Effect.orDie,
        );

        const cancel = Effect.fnUntraced(function* (
          sessionId: SessionId,
          { name, onceCancelled }: OwedWorkKind,
        ) {
          const cancelled = yield* sql`DELETE FROM owed_work
            WHERE session_id = ${sessionId} AND kind = ${name} RETURNING id`;
          if (cancelled.length > 0 && onceCancelled !== undefined) {
            yield* onceCancelled(sessionId);
          }
        });

        const cancelLost = (sessionId: SessionId) =>
          Effect.orDie(
            Effect.forEach(lostKinds(), (kind) => cancel(sessionId, kind), { discard: true }),
          );

        const tellWhatIsDue = Effect.fnUntraced(function* ({ beforeTakeUp, name }: OwedWorkKind) {
          const now = yield* Clock.currentTimeMillis;
          const due = yield* sql<SavedPiece>`
            SELECT session_id AS "sessionId", piece AS saved FROM owed_work
            WHERE kind = ${name} AND COALESCE(available_at, 0) <= ${now} ORDER BY id`;
          yield* beforeTakeUp?.(due) ?? Effect.void;
        });

        const takeUp = Effect.gen(function* () {
          const listed = yield* sql`SELECT name FROM sqlite_schema
                                    WHERE type = 'table' AND name = 'owed_work'`;
          if (listed.length === 0) {
            return;
          }
          const left = yield* sql<{ readonly session_id: SessionId }>`
            SELECT DISTINCT session_id FROM owed_work`;
          if (left.length > 0) {
            yield* Effect.forEach(kinds.values(), tellWhatIsDue, { discard: true });
          }
          yield* Effect.forEach(left, ({ session_id }) => wake(session_id), { discard: true });
        }).pipe(Effect.orDie);

        return OwedWork.of({
          add,
          owe,
          oweAnew,
          oweOnce,
          drop,
          replace,
          onceNoneOf,
          isNext,
          wake,
          endRemoved,
          sessionsWithLost,
          cancelLost,
          takeUp,
        });
      }),
    );
}

import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  FiberSet,
  Layer,
  Schema,
  Semaphore,
} from "effect";
import type { Fiber } from "effect";

import { Database } from "./database/database.ts";
import type { SessionId } from "./shapes.ts";

/** A kind of work the Host owes, with the rule for a crash (ADR 0024). */
export interface OwedWorkKind {
  /** Kept with each piece over a restart, so no two kinds share one. */
  readonly name: string;
  /**
   * What the Host's next start does with a piece not done: work lost with a Harness's stream is
   * cancelled, and work safe to repeat is taken up again. Only the latter is tried again where it
   * fails while the Host runs.
   */
  readonly atHostStart: "cancelled" | "takenUpAgain";
  /** Whether its pieces run beside the rest of their Session's, one after another among themselves. */
  readonly besideTheRest?: boolean;
  /** The kinds whose pieces it does not wait behind, by name. */
  readonly passes?: ReadonlyArray<string>;
  /**
   * Whether the Session's pieces of the kind can be carried out now. One that cannot keeps its place
   * and holds nothing up, and is looked at again as the Session's list is.
   */
  readonly isDue?: (sessionId: SessionId) => boolean;
  /** Run where the Host's start cancels pieces of a Session's, in that transaction. */
  readonly onceCancelled?: (sessionId: SessionId) => Effect.Effect<void>;
  /**
   * What waits behind the piece in its Session goes ahead once it is done or given up. A piece whose
   * `carryOut` is interrupted stays on the list. A piece it answers takes its place at the list's end,
   * unless the list holds the same one: both are one step.
   */
  readonly carryOut: (
    sessionId: SessionId,
    saved: string,
  ) => Effect.Effect<OwedPiece | void, unknown>;
  /**
   * Settles a piece none of whose tries went through, before it leaves the list, with the last failure
   * where this run of the Host saw it. A crash in between has the next start run it again.
   */
  readonly onGivenUp?: (
    sessionId: SessionId,
    saved: string,
    lastFailure: Cause.Cause<unknown> | null,
  ) => Effect.Effect<void>;
}

export interface OwedPiece {
  readonly kind: string;
  readonly saved: string;
}

export interface OwedWorkKindOf<Piece> extends OwedWorkKind {
  readonly owes: (piece: Piece) => OwedPiece;
}

type OwedWorkRule<Piece> = Omit<OwedWorkKind, "carryOut" | "name" | "onGivenUp"> & {
  readonly carryOut: (
    sessionId: SessionId,
    piece: Piece,
  ) => Effect.Effect<OwedPiece | void, unknown>;
  readonly onGivenUp?: (
    sessionId: SessionId,
    piece: Piece,
    lastFailure: Cause.Cause<unknown> | null,
  ) => Effect.Effect<void>;
};

/** The pieces of one kind as the list keeps them, apart from how they are carried out. */
export const owedPieces = <Piece, Encoded>(name: string, piece: Schema.Codec<Piece, Encoded>) => {
  const saved = Schema.fromJsonString(Schema.toCodecJson(piece));
  const encode = Schema.encodeSync(saved);
  const decode = (text: string) => Effect.orDie(Schema.decodeEffect(saved)(text));
  const owes = (owed: Piece): OwedPiece => ({ kind: name, saved: encode(owed) });
  return {
    name,
    owes,
    kind: ({ carryOut, onGivenUp, ...rule }: OwedWorkRule<Piece>): OwedWorkKindOf<Piece> => ({
      ...rule,
      name,
      owes,
      carryOut: (sessionId, text) =>
        Effect.flatMap(decode(text), (owed) => carryOut(sessionId, owed)),
      ...(onGivenUp === undefined
        ? null
        : {
            onGivenUp: (sessionId, text, lastFailure) =>
              Effect.flatMap(decode(text), (owed) => onGivenUp(sessionId, owed, lastFailure)),
          }),
    }),
  };
};

export const owedWorkKind = <Piece, Encoded>({
  name,
  piece,
  ...rule
}: OwedWorkRule<Piece> & {
  readonly name: string;
  readonly piece: Schema.Codec<Piece, Encoded>;
}): OwedWorkKindOf<Piece> => owedPieces(name, piece).kind(rule);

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
  readonly piece: string;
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
    /** Whether the piece is the oldest of its kind that the Session's list holds. */
    readonly isNext: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<boolean>;
    /** Has the worker carry out what the Session's list holds, once that is saved. */
    readonly wake: (sessionId: SessionId) => Effect.Effect<void>;
    /**
     * Ends what is under way for pieces that left the list otherwise than by being done, as a delete
     * removes its Session's: what the Session owes after it waits for none of them.
     */
    readonly endRemoved: (sessionId: SessionId) => Effect.Effect<void>;
    /** Treats what the last run of the Host left on the list as each kind says. */
    readonly takeUp: Effect.Effect<void>;
  }
>()("dm-bench/core/OwedWork") {
  static readonly layer = (ofModules: ReadonlyArray<OwedWorkKind>) =>
    Layer.effect(
      OwedWork,
      Effect.gen(function* () {
        const sql = yield* Database;
        const working = yield* FiberSet.make<void>();
        // A piece leaves the list, and `underWay`, under the permit that a look at both has: a look
        // that found it on the list and no longer under way would begin it twice (#102).
        const looking = yield* Semaphore.make(1);
        const kinds = new Map<string, OwedWorkKind>();
        const underWay = new Map<SessionId, Map<number, UnderWay>>();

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
        const waitsBehind = (row: OwedRow, before: OwedRow): boolean =>
          oneAtATime(row)
            ? oneAtATime(before) && kinds.get(row.kind)?.passes?.includes(before.kind) !== true
            : row.kind === before.kind;

        const owe = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql`INSERT INTO owed_work (session_id, kind, piece)
              VALUES (${sessionId}, ${kind}, ${saved})`.pipe(Effect.asVoid, Effect.orDie);

        const oweAnew = (sessionId: SessionId, piece: OwedPiece) =>
          Effect.andThen(
            Effect.orDie(sql`DELETE FROM owed_work WHERE session_id = ${sessionId}
                             AND kind = ${piece.kind} AND piece = ${piece.saved}`),
            owe(sessionId, piece),
          );

        const oweOnce = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql`INSERT INTO owed_work (session_id, kind, piece)
              SELECT ${sessionId}, ${kind}, ${saved}
              WHERE NOT EXISTS (SELECT 1 FROM owed_work WHERE session_id = ${sessionId}
                AND kind = ${kind} AND piece = ${saved})`.pipe(Effect.asVoid, Effect.orDie);

        const countTheTryAhead = ({ id }: OwedRow, kind: OwedWorkKind) =>
          sql<{ readonly tries: number }>`
            UPDATE owed_work SET tries = tries + 1, available_at = NULL
            WHERE id = ${id} AND tries < ${triesOf(kind)} RETURNING tries`.pipe(
            Effect.map((rows) => rows[0]?.tries),
            Effect.orDie,
          );

        const isListed = ({ id }: OwedRow) =>
          sql`SELECT id FROM owed_work WHERE id = ${id}`.pipe(
            Effect.map((rows) => rows.length > 0),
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

        const giveUp = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
          lastFailure: Cause.Cause<unknown> | null,
        ) {
          yield* Effect.logWarning("A piece of owed work failed.", row.kind, lastFailure);
          const settled = yield* Effect.exit(
            Effect.suspend(
              () => kind.onGivenUp?.(sessionId, row.piece, lastFailure) ?? Effect.void,
            ),
          );
          if (Exit.isFailure(settled)) {
            yield* Cause.hasInterruptsOnly(settled.cause)
              ? Effect.interrupt
              : Effect.logWarning("Given up owed work was not settled.", row.kind, settled.cause);
          }
        });

        const tryUntilDone = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
          lastFailure: Cause.Cause<unknown> | null = null,
        ): Effect.fn.Return<OwedPiece | void> {
          const tries = yield* countTheTryAhead(row, kind);
          if (tries === undefined) {
            const isOutOfTries = yield* isListed(row);
            return yield* isOutOfTries
              ? giveUp(kind, sessionId, row, lastFailure)
              : Effect.undefined;
          }
          const tried = yield* Effect.exit(
            Effect.suspend(() => kind.carryOut(sessionId, row.piece)),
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
            return yield* giveUp(kind, sessionId, row, cause);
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

        const leavesTheList = ({ id }: OwedRow, sessionId: SessionId, next: OwedPiece | void) =>
          sql`DELETE FROM owed_work WHERE id = ${id} RETURNING id`.pipe(
            Effect.flatMap((left) =>
              next === undefined || left.length === 0 ? Effect.void : oweOnce(sessionId, next),
            ),
            sql.withTransaction,
            Effect.orDie,
          );

        const begin = (sessionId: SessionId, row: OwedRow): Effect.Effect<void> => {
          const piece: UnderWay = { row, fiber: null };
          const pieces = underWay.get(sessionId) ?? new Map<number, UnderWay>();
          pieces.set(row.id, piece);
          underWay.set(sessionId, pieces);
          const isOver = Effect.sync(() => noLongerUnderWay(sessionId, piece));
          const carried = carryOut(sessionId, row).pipe(
            Effect.flatMap((next) =>
              looking.withPermit(
                Effect.uninterruptible(
                  leavesTheList(row, sessionId, next).pipe(
                    Effect.andThen(isOver),
                    Effect.andThen(beginWhatWaitsForNone(sessionId)),
                  ),
                ),
              ),
            ),
            Effect.ensuring(isOver),
          );
          return Effect.map(FiberSet.run(working, Effect.interruptible(carried)), (fiber) => {
            piece.fiber = fiber;
          });
        };

        const listOf = (sessionId: SessionId) =>
          Effect.orDie(
            sql<OwedRow>`SELECT id, kind, piece, available_at FROM owed_work
                         WHERE session_id = ${sessionId} ORDER BY id`,
          );

        const beginWhatWaitsForNone = (sessionId: SessionId): Effect.Effect<void> =>
          Effect.gen(function* () {
            const listed = yield* listOf(sessionId);
            const before = [...(underWay.get(sessionId)?.values() ?? [])].map(({ row }) => row);
            const begun = new Set(before.map(({ id }) => id));
            for (const row of listed) {
              if (begun.has(row.id) || kinds.get(row.kind)?.isDue?.(sessionId) === false) {
                continue;
              }
              if (!before.some((earlier) => waitsBehind(row, earlier))) {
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
            }),
          );

        const isNext = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql<{ readonly piece: string }>`
            SELECT piece FROM owed_work WHERE session_id = ${sessionId} AND kind = ${kind}
            ORDER BY id LIMIT 1`.pipe(
            Effect.map((rows) => rows[0]?.piece === saved),
            Effect.orDie,
          );

        const cancel = Effect.fnUntraced(function* ({ name, onceCancelled }: OwedWorkKind) {
          const cancelled = yield* sql<{ readonly session_id: SessionId }>`
            DELETE FROM owed_work WHERE kind = ${name} RETURNING session_id`;
          if (onceCancelled !== undefined) {
            const sessions = new Set(cancelled.map(({ session_id }) => session_id));
            yield* Effect.forEach(sessions, onceCancelled, { discard: true });
          }
        });

        const takeUp = Effect.gen(function* () {
          const listed = yield* sql`SELECT name FROM sqlite_schema
                                    WHERE type = 'table' AND name = 'owed_work'`;
          if (listed.length === 0) {
            return;
          }
          const lost = [...kinds.values()].filter(({ atHostStart }) => atHostStart === "cancelled");
          yield* sql.withTransaction(Effect.forEach(lost, cancel, { discard: true }));
          const left = yield* sql<{ readonly session_id: SessionId }>`
            SELECT DISTINCT session_id FROM owed_work`;
          yield* Effect.forEach(left, ({ session_id }) => wake(session_id), { discard: true });
        }).pipe(Effect.orDie);

        return OwedWork.of({ add, owe, oweAnew, oweOnce, isNext, wake, endRemoved, takeUp });
      }),
    );
}

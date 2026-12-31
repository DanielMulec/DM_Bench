import { Cause, Context, Duration, Effect, Exit, FiberSet, Layer, Schema, Semaphore } from "effect";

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
  /** Run where the Host's start cancels pieces of a Session's, in that transaction. */
  readonly onceCancelled?: (sessionId: SessionId) => Effect.Effect<void>;
  /**
   * What waits behind the piece in its Session goes ahead once it is done or given up. A piece whose
   * `carryOut` is interrupted stays on the list.
   */
  readonly carryOut: (sessionId: SessionId, saved: string) => Effect.Effect<void, unknown>;
}

interface OwedPiece {
  readonly kind: string;
  readonly saved: string;
}

export interface OwedWorkKindOf<Piece> extends OwedWorkKind {
  readonly owes: (piece: Piece) => OwedPiece;
}

type OwedWorkRule<Piece> = Omit<OwedWorkKind, "carryOut" | "name"> & {
  readonly carryOut: (sessionId: SessionId, piece: Piece) => Effect.Effect<void, unknown>;
};

/** The pieces of one kind as the list keeps them, apart from how they are carried out. */
export const owedPieces = <Piece, Encoded>(name: string, piece: Schema.Codec<Piece, Encoded>) => {
  const saved = Schema.fromJsonString(Schema.toCodecJson(piece));
  const encode = Schema.encodeSync(saved);
  const decode = Schema.decodeEffect(saved);
  const owes = (owed: Piece): OwedPiece => ({ kind: name, saved: encode(owed) });
  return {
    name,
    owes,
    kind: ({ carryOut, ...rule }: OwedWorkRule<Piece>): OwedWorkKindOf<Piece> => ({
      ...rule,
      name,
      owes,
      carryOut: (sessionId, text) =>
        Effect.flatMap(Effect.orDie(decode(text)), (owed) => carryOut(sessionId, owed)),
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

const waitAfter = (tries: number): Duration.Duration =>
  Duration.min(Duration.times(firstWait, 2 ** (tries - 1)), longestWait);

interface OwedRow {
  readonly id: number;
  readonly kind: string;
  readonly piece: string;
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
    /** Whether the piece is the oldest of its kind that the Session's list holds. */
    readonly isNext: (sessionId: SessionId, piece: OwedPiece) => Effect.Effect<boolean>;
    /** Has the worker carry out what the Session's list holds, once that is saved. */
    readonly wake: (sessionId: SessionId) => Effect.Effect<void>;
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
        const looking = yield* Semaphore.make(1);
        const kinds = new Map<string, OwedWorkKind>();
        const underWay = new Map<SessionId, Map<number, OwedRow>>();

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

        const done = ({ id }: OwedRow) =>
          Effect.asVoid(Effect.orDie(sql`DELETE FROM owed_work WHERE id = ${id}`));

        const countATry = ({ id }: OwedRow) =>
          sql<{ readonly tries: number }>`
            UPDATE owed_work SET tries = tries + 1 WHERE id = ${id} RETURNING tries`.pipe(
            Effect.map((rows) => rows[0]?.tries),
            Effect.orDie,
          );

        const tryUntilDone = Effect.fnUntraced(function* (
          kind: OwedWorkKind,
          sessionId: SessionId,
          row: OwedRow,
        ): Effect.fn.Return<void> {
          const tries = kind.atHostStart === "takenUpAgain" ? yield* countATry(row) : triesInAll;
          if (tries === undefined) {
            return;
          }
          const tried = yield* Effect.exit(
            Effect.suspend(() => kind.carryOut(sessionId, row.piece)),
          );
          if (Exit.isSuccess(tried)) {
            return;
          }
          if (Cause.hasInterruptsOnly(tried.cause)) {
            return yield* Effect.interrupt;
          }
          if (tries >= triesInAll) {
            return yield* Effect.logWarning("A piece of owed work failed.", row.kind, tried.cause);
          }
          yield* Effect.logWarning("Owed work failed and is tried again.", row.kind, tried.cause);
          yield* Effect.sleep(waitAfter(tries));
          return yield* tryUntilDone(kind, sessionId, row);
        });

        const carryOut = (sessionId: SessionId, row: OwedRow) => {
          const kind = kinds.get(row.kind);
          const carried =
            kind === undefined
              ? Effect.logWarning(
                  "Owed work of a kind the Host does not have was dropped.",
                  row.kind,
                )
              : tryUntilDone(kind, sessionId, row);
          return Effect.andThen(carried, done(row));
        };

        const begin = (sessionId: SessionId, row: OwedRow): Effect.Effect<void> => {
          const pieces = underWay.get(sessionId) ?? new Map<number, OwedRow>();
          pieces.set(row.id, row);
          underWay.set(sessionId, pieces);
          const noLongerUnderWay = Effect.sync(() => {
            pieces.delete(row.id);
            if (pieces.size === 0 && underWay.get(sessionId) === pieces) {
              underWay.delete(sessionId);
            }
          });
          return Effect.asVoid(
            FiberSet.run(
              working,
              Effect.interruptible(
                Effect.andThen(
                  Effect.ensuring(carryOut(sessionId, row), noLongerUnderWay),
                  beginWhatWaitsForNone(sessionId),
                ),
              ),
            ),
          );
        };

        const beginWhatWaitsForNone = (sessionId: SessionId): Effect.Effect<void> =>
          looking.withPermit(
            Effect.gen(function* () {
              const listed = yield* Effect.orDie(
                sql<OwedRow>`SELECT id, kind, piece FROM owed_work WHERE session_id = ${sessionId}
                             ORDER BY id`,
              );
              const before = [...(underWay.get(sessionId)?.values() ?? [])];
              const begun = new Set(before.map(({ id }) => id));
              for (const row of listed.filter(({ id }) => !begun.has(id))) {
                if (!before.some((earlier) => waitsBehind(row, earlier))) {
                  yield* begin(sessionId, row);
                }
                before.push(row);
              }
            }),
          );

        const wake = (sessionId: SessionId) =>
          Effect.asVoid(
            FiberSet.run(working, Effect.interruptible(beginWhatWaitsForNone(sessionId))),
          );

        const owe = (sessionId: SessionId, { kind, saved }: OwedPiece) =>
          sql`INSERT INTO owed_work (session_id, kind, piece)
              VALUES (${sessionId}, ${kind}, ${saved})`.pipe(Effect.asVoid, Effect.orDie);

        const oweAnew = (sessionId: SessionId, piece: OwedPiece) =>
          Effect.andThen(
            Effect.orDie(sql`DELETE FROM owed_work WHERE session_id = ${sessionId}
                             AND kind = ${piece.kind} AND piece = ${piece.saved}`),
            owe(sessionId, piece),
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

        return OwedWork.of({ add, owe, oweAnew, isNext, wake, takeUp });
      }),
    );
}

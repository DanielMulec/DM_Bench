import { Context, Effect, FiberSet, Layer, Schema } from "effect";

import { Database } from "./database/database.ts";
import type { SessionId } from "./shapes.ts";

/** A kind of work the Host owes, with the rule for a crash (ADR 0024). */
export interface OwedWorkKind {
  /** Kept with each piece over a restart, so no two kinds share one. */
  readonly name: string;
  /**
   * What the Host's next start does with a piece not done: work lost with a Harness's stream is
   * cancelled, and work safe to repeat is taken up again.
   */
  readonly atHostStart: "cancelled" | "takenUpAgain";
  /** The Session's next piece waits until it is done, and goes ahead also where it fails. */
  readonly carryOut: (sessionId: SessionId, saved: string) => Effect.Effect<void>;
}

interface OwedPiece {
  readonly kind: string;
  readonly saved: string;
}

export interface OwedWorkKindOf<Piece> extends OwedWorkKind {
  readonly owes: (piece: Piece) => OwedPiece;
}

export const owedWorkKind = <Piece, Encoded>({
  atHostStart,
  carryOut,
  name,
  piece,
}: Pick<OwedWorkKind, "atHostStart" | "name"> & {
  readonly piece: Schema.Codec<Piece, Encoded>;
  readonly carryOut: (sessionId: SessionId, piece: Piece) => Effect.Effect<void>;
}): OwedWorkKindOf<Piece> => {
  const saved = Schema.fromJsonString(Schema.toCodecJson(piece));
  const encode = Schema.encodeSync(saved);
  const decode = Schema.decodeEffect(saved);
  return {
    name,
    atHostStart,
    carryOut: (sessionId, text) =>
      Effect.flatMap(Effect.orDie(decode(text)), (owed) => carryOut(sessionId, owed)),
    owes: (owed) => ({ kind: name, saved: encode(owed) }),
  };
};

interface OwedRow {
  readonly id: number;
  readonly kind: string;
  readonly piece: string;
}

/**
 * The one list of the work the Host owes, in the Core's database (ADR 0024). Within a Session its
 * worker carries out one piece at a time, the oldest first; no Session waits for another's.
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
    /** Whether the piece is the oldest the Session's list holds. */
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
        const kinds = new Map<string, OwedWorkKind>();
        const workers = new Map<SessionId, { woken: boolean }>();

        const add = (kind: OwedWorkKind) =>
          Effect.suspend(() => {
            if (kinds.has(kind.name)) {
              return Effect.die(new Error(`Two kinds of owed work are named ${kind.name}.`));
            }
            kinds.set(kind.name, kind);
            return Effect.void;
          });
        yield* Effect.forEach(ofModules, add, { discard: true });

        const oldestOf = (sessionId: SessionId) =>
          sql<OwedRow>`SELECT id, kind, piece FROM owed_work WHERE session_id = ${sessionId}
                       ORDER BY id LIMIT 1`.pipe(
            Effect.map((rows) => rows[0]),
            Effect.orDie,
          );

        const carryOut = (sessionId: SessionId, { id, kind: name, piece }: OwedRow) => {
          const kind = kinds.get(name);
          const carried =
            kind === undefined
              ? Effect.logWarning("Owed work of a kind the Host does not have was dropped.", name)
              : Effect.catchDefect(
                  Effect.suspend(() => kind.carryOut(sessionId, piece)),
                  (defect) => Effect.logWarning("A piece of owed work failed.", name, defect),
                );
          return Effect.andThen(carried, Effect.orDie(sql`DELETE FROM owed_work WHERE id = ${id}`));
        };

        const work = Effect.fnUntraced(function* (
          sessionId: SessionId,
          worker: { woken: boolean },
        ) {
          while (worker.woken) {
            worker.woken = false;
            for (
              let next = yield* oldestOf(sessionId);
              next !== undefined;
              next = yield* oldestOf(sessionId)
            ) {
              yield* carryOut(sessionId, next);
            }
            if (!worker.woken) {
              workers.delete(sessionId);
            }
          }
        });

        const wake = (sessionId: SessionId) =>
          Effect.suspend(() => {
            const awake = workers.get(sessionId);
            if (awake !== undefined) {
              awake.woken = true;
              return Effect.void;
            }
            const worker = { woken: true };
            workers.set(sessionId, worker);
            const untilDone = work(sessionId, worker).pipe(
              Effect.onError(() =>
                Effect.sync(() => {
                  workers.delete(sessionId);
                }),
              ),
              Effect.interruptible,
            );
            return Effect.asVoid(FiberSet.run(working, untilDone));
          });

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
          Effect.map(oldestOf(sessionId), (row) => row?.kind === kind && row.piece === saved);

        const takeUp = Effect.gen(function* () {
          const listed = yield* sql`SELECT name FROM sqlite_schema
                                    WHERE type = 'table' AND name = 'owed_work'`;
          if (listed.length === 0) {
            return;
          }
          const lost = [...kinds.values()].flatMap(({ atHostStart, name }) =>
            atHostStart === "cancelled" ? [name] : [],
          );
          if (lost.length > 0) {
            yield* sql`DELETE FROM owed_work WHERE kind IN ${sql.in(lost)}`;
          }
          const left = yield* sql<{ readonly session_id: SessionId }>`
            SELECT DISTINCT session_id FROM owed_work`;
          yield* Effect.forEach(left, ({ session_id }) => wake(session_id), { discard: true });
        }).pipe(Effect.orDie);

        return OwedWork.of({ add, owe, oweAnew, isNext, wake, takeUp });
      }),
    );
}

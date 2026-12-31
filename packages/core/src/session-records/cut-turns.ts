import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import {
  BackgroundTask,
  ContinuationMessage,
  HarnessRequest,
  TurnId,
  UserMessage,
} from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import type { RecordStatements } from "./statements.ts";

const continuationsCutInARow = 3;

/** A Turn that DM Bench's stop cut, with which the Harness is to go on. */
interface CutTurn {
  readonly turn: TurnId;
  /** The Turn's end, in milliseconds since 1970. */
  readonly cutAt: number;
  /** Whether Background Tasks of the Session were cut with it. */
  readonly tasksEnded: boolean;
}

/**
 * What the Host's start makes of a Session's continuation: one to owe in place of any owed before, none
 * any more, as while the setting is off or a question waits for its answer, or, where no Turn was cut that a Client is told of, what the last
 * run left on the list.
 */
export type ToContinue =
  | { readonly _tag: "Owed"; readonly cut: CutTurn }
  | { readonly _tag: "None" }
  | { readonly _tag: "AsBefore" };

const Bit = Schema.Literals([0, 1]);

const LeftRunning = Schema.Struct({
  id: TurnId,
  continues: Schema.NullOr(TurnId),
  wanted: Bit,
  tasks_open: Bit,
});

/**
 * Which Turns DM Bench's stop cut are to go on. `aroundTheClose` reads what the last run left open of a
 * Session before `close` ends it, in the transaction that sorts the Session out.
 */
export const cutTurnStatements = (
  sql: Database["Service"],
  { openRequestOf }: Pick<RecordStatements, "openRequestOf">,
) => {
  const leftRunning = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: LeftRunning,
    execute: (sessionId) =>
      sql`SELECT t.id, t.continues,
            (t.stopping = 0
              AND (SELECT conversation_id FROM harness_conversations c
                WHERE c.id = t.harness_conversation_id) IS NOT NULL
              AND (t.harness_started IS NOT NULL OR EXISTS (
                SELECT 1 FROM message_hand_overs h
                WHERE h.session_id = t.session_id AND h.confirmed_at IS NOT NULL AND h.item_id = (
                  SELECT i.id FROM session_items i
                  WHERE i.session_id = t.session_id AND i.turn_id = t.id
                    AND i.kind IN (${UserMessage.identifier}, ${ContinuationMessage.identifier})
                  ORDER BY i.position LIMIT 1)))
              AND NOT EXISTS (SELECT 1 FROM session_items i
                WHERE i.session_id = t.session_id AND i.turn_id = t.id
                  AND i.kind = ${HarnessRequest.identifier} AND i.closing IS NULL)) AS wanted,
            EXISTS (SELECT 1 FROM session_items i WHERE i.session_id = t.session_id
              AND i.kind = ${BackgroundTask.identifier} AND i.closing IS NULL) AS tasks_open
          FROM turns t
          WHERE t.rowid = (SELECT MAX(rowid) FROM turns WHERE session_id = ${sessionId})
            AND t.end_reason IS NULL`,
  });

  const cutInARow = Effect.fnUntraced(function* (sessionId: SessionId, oneMore: boolean) {
    const counted = yield* sql<{ readonly continuations_cut: number }>`
      UPDATE sessions SET continuations_cut = continuations_cut + ${oneMore ? 1 : 0}
      WHERE id = ${sessionId} RETURNING continuations_cut`;
    return counted[0]?.continuations_cut ?? 0;
  });

  const countCrashesInARowAnew = (sessionId: SessionId) =>
    sql`UPDATE sessions SET continuations_cut = 0 WHERE id = ${sessionId}`.pipe(Effect.asVoid);

  const isSwitchedOn = Effect.map(
    sql`SELECT 1 FROM bench_settings WHERE id = 1 AND continue_cut_turns = 1`,
    (rows) => rows.length > 0,
  );

  const aroundTheClose = Effect.fnUntraced(function* <A, E>(
    sessionId: SessionId,
    byACrash: boolean,
    close: Effect.Effect<A, E>,
  ) {
    const left = yield* leftRunning(sessionId);
    const closed = yield* close;
    // Of the requests, the close leaves open only the questions whose answers still go out (#109).
    const waitsForAnAnswer = Option.isSome(yield* openRequestOf(sessionId));
    if (waitsForAnAnswer || !(yield* isSwitchedOn)) {
      return [closed, { _tag: "None" } satisfies ToContinue] as const;
    }
    if (Option.isNone(left)) {
      return [closed, { _tag: "AsBefore" } satisfies ToContinue] as const;
    }
    const { continues, id, tasks_open, wanted } = left.value;
    const [cut] = yield* sql<{ readonly ended_at: number; readonly never_began: 0 | 1 }>`
      SELECT ended_at, never_began FROM turns WHERE id = ${id}`;
    const neverBegan = cut?.never_began === 1;
    const inARow = yield* cutInARow(sessionId, continues !== null && byACrash && !neverBegan);
    const toContinue = (): ToContinue => {
      if (continues !== null && neverBegan) {
        return { _tag: "AsBefore" };
      }
      return inARow < continuationsCutInARow && wanted === 1 && cut !== undefined
        ? { _tag: "Owed", cut: { turn: id, cutAt: cut.ended_at, tasksEnded: tasks_open === 1 } }
        : { _tag: "None" };
    };
    return [closed, toContinue()] as const;
  });

  // Only Turns that tried to go on with the cut one may follow it: with a message handed to no Harness,
  // as one handed over is never handed over again (ADR 0025), with none and no stop of the user's, and
  // with no end that every start meets again.
  const stillToContinue = (sessionId: SessionId, cut: TurnId) =>
    sql<{ readonly id: string }>`
      SELECT id FROM turns cut WHERE cut.session_id = ${sessionId} AND cut.id = ${cut}
        AND NOT EXISTS (
          SELECT 1 FROM turns later
          WHERE later.session_id = cut.session_id AND later.rowid > cut.rowid
            AND (later.continues IS NOT cut.id OR later.end_reason IS NULL
              OR later.stopping = 1 OR later.stop_reason IS NOT NULL OR EXISTS (
              SELECT 1 FROM session_items i JOIN message_hand_overs h
                ON h.session_id = i.session_id AND h.item_id = i.id
              WHERE i.session_id = later.session_id AND i.turn_id = later.id
                AND (i.kind = ${UserMessage.identifier} OR h.handing_at IS NOT NULL))))`.pipe(
      Effect.map((found) => found.length > 0),
      Effect.orDie,
    );

  return { aroundTheClose, countCrashesInARowAnew, stillToContinue };
};

import { Effect, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import { SessionChange } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import type { RecordStatements } from "./statements.ts";

/** The statements that close what a run of the Host left open in the Session Records. */
export const leftOpenStatements = (sql: Database["Service"], statements: RecordStatements) => {
  const sessionsLeftOpen = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ session_id: Schema.String }),
    execute: () =>
      sql`SELECT session_id FROM turns WHERE end_reason IS NULL
          UNION SELECT session_id FROM session_items WHERE closing IS NULL`,
  });

  const sessionRecordTables = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ name: Schema.String }),
    execute: () =>
      sql`SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name IN ('turns', 'session_items')`,
  });

  const closeSession = Effect.fnUntraced(function* (sessionId: SessionId) {
    const items = yield* sql<{ readonly id: string }>`
      UPDATE session_items SET closing = 'cancelled'
      WHERE session_id = ${sessionId} AND closing IS NULL RETURNING id`;
    const turns = yield* sql<{ readonly id: string; readonly ended_at: number }>`
      UPDATE turns SET
        ended_at = MAX(started_at,
          (SELECT MAX(changed_at, COALESCE(last_seen + 1, 0)) FROM sessions
           WHERE id = ${sessionId})),
        end_reason = 'hostStopped', end_message = NULL, stop_reason = NULL
      WHERE session_id = ${sessionId} AND end_reason IS NULL RETURNING id, ended_at`;
    const endedAt = turns.reduce<number | null>(
      (latest, turn) => Math.max(latest ?? turn.ended_at, turn.ended_at),
      null,
    );
    yield* statements.writeRow(sessionId, { activityAt: endedAt, title: null });
    return new SessionChange({
      number: yield* statements.nextNumber(sessionId),
      items: yield* statements.savedItems(
        sessionId,
        items.map((item) => item.id),
      ),
      turns: yield* statements.savedTurns(
        sessionId,
        turns.map((turn) => turn.id),
      ),
    });
  });

  return { sessionsLeftOpen, sessionRecordTables, closeSession };
};

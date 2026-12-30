import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import { SessionId, SnapshotOutcome, TurnId, TurnSnapshots } from "../shapes.ts";
import type { TurnChanges } from "../shapes.ts";
import { encodeChanges } from "./rows.ts";
import type { RecordStatements } from "./statements.ts";

const encodeOutcome = Schema.encodeSync(Schema.fromJsonString(SnapshotOutcome));

/** A Turn DM Bench's stop cut, whose first Snapshot was taken or tried, and whose second is not. */
export interface AwaitingSecondSnapshot {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly snapshots: TurnSnapshots;
}

export const leftOpenStatements = (sql: Database["Service"], statements: RecordStatements) => {
  const sessionsLeftOpen = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ session_id: Schema.String }),
    execute: () =>
      sql`SELECT session_id FROM turns WHERE end_reason IS NULL
          UNION SELECT session_id FROM session_items WHERE closing IS NULL`,
  });

  const tables = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ name: Schema.String }),
    execute: () =>
      sql`SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name IN ('turns', 'session_items', 'queued_messages')`,
  });

  const sessionRecordTables = () =>
    Effect.map(tables(), (rows): ReadonlySet<string> => new Set(rows.map(({ name }) => name)));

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
    return yield* statements.nextChange(
      sessionId,
      items.map((item) => item.id),
      turns.map((turn) => turn.id),
    );
  });

  // SQLite's `json_extract` gives SQL NULL for a JSON null and for a missing key, and
  // `json_set` replaces the one value at its path (https://www.sqlite.org/json1.html).
  const awaiting = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({
      session_id: SessionId,
      id: TurnId,
      snapshots: Schema.fromJsonString(TurnSnapshots),
    }),
    execute: () =>
      sql`SELECT session_id, id, snapshots FROM turns
          WHERE end_reason = 'hostStopped' AND snapshots IS NOT NULL
            AND json_extract(snapshots, '$.after') IS NULL
          ORDER BY started_at, rowid`,
  });

  const awaitingSecond = Effect.map(awaiting(), (rows) =>
    rows.map((row): AwaitingSecondSnapshot => ({
      sessionId: row.session_id,
      turnId: row.id,
      snapshots: row.snapshots,
    })),
  );

  const writeSecond = Effect.fnUntraced(function* (
    sessionId: SessionId,
    turnId: TurnId,
    after: SnapshotOutcome,
    changes: TurnChanges | null,
  ) {
    const written = yield* sql<{ readonly id: string }>`
      UPDATE turns SET snapshots = json_set(snapshots, '$.after', json(${encodeOutcome(after)})),
        changes = ${encodeChanges(changes)}
      WHERE session_id = ${sessionId} AND id = ${turnId} AND snapshots IS NOT NULL
        AND json_extract(snapshots, '$.after') IS NULL
      RETURNING id`;
    return written.length === 0
      ? Option.none()
      : Option.some(yield* statements.nextChange(sessionId, [], [turnId]));
  });

  return { sessionsLeftOpen, sessionRecordTables, closeSession, awaitingSecond, writeSecond };
};

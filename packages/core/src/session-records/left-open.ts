import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import {
  ContinuationMessage,
  HarnessRequest,
  Question,
  SessionId,
  SnapshotOutcome,
} from "../shapes.ts";
import type { TurnChanges, TurnId } from "../shapes.ts";
import { encodeChanges } from "./rows.ts";
import type { queueStatements } from "./queue.ts";
import { shownTurnCondition } from "./shown-turns.ts";
import type { RecordStatements } from "./statements.ts";

const encodeOutcome = Schema.encodeSync(Schema.fromJsonString(SnapshotOutcome));

export const leftOpenStatements = (
  sql: Database["Service"],
  statements: RecordStatements,
  queue: ReturnType<typeof queueStatements>,
) => {
  const shown = sql.literal(shownTurnCondition("turns"));

  // T3 Code keeps a question for an answer that goes as a message, and ends every other request and
  // each one of a stopped run (#109). A Stop also ends the Background Tasks of the Turns before, whose
  // questions a kill can leave open behind the stopped Turn's saved end.
  const staysAnswerable = sql`(session_items.kind = ${HarnessRequest.identifier}
    AND session_items.content ->> '$.request._tag' = ${Question.identifier}
    AND NOT EXISTS (SELECT 1 FROM turns stopped
      JOIN turns asking ON asking.id = session_items.turn_id
      WHERE stopped.session_id = session_items.session_id AND stopped.stopping = 1
        AND stopped.rowid >= asking.rowid))`;

  const sessionsLeftOpen = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ session_id: SessionId }),
    execute: () =>
      sql`SELECT session_id FROM turns WHERE end_reason IS NULL
          UNION SELECT session_id FROM session_items WHERE closing IS NULL AND NOT ${staysAnswerable}
          UNION ${queue.sessionsToSortOut}`,
  });

  const keepsWhatItReads = Effect.map(
    sql`SELECT name FROM pragma_table_info('queued_messages') WHERE name = 'skips_hold'`,
    (columns) => columns.length > 0,
  );

  const holdsOnlyMessagesNeverHandedOver = sql`harness_started IS NULL AND NOT EXISTS (
    SELECT 1 FROM session_items i WHERE i.session_id = turns.session_id AND i.turn_id = turns.id
      AND (i.content ->> '$.backInQueue') IS NOT 1
      AND NOT (i.kind = ${ContinuationMessage.identifier} AND EXISTS (
        SELECT 1 FROM message_hand_overs h
        WHERE h.session_id = i.session_id AND h.item_id = i.id AND h.handing_at IS NULL)))`;

  const closeSession = Effect.fnUntraced(function* (sessionId: SessionId) {
    const back = yield* queue.takeBackNeverHanded(sessionId);
    const held = yield* queue.holdIfAnyWaits(sessionId);
    const items = yield* sql<{ readonly id: string }>`
      UPDATE session_items SET closing = 'cancelled'
      WHERE session_id = ${sessionId} AND closing IS NULL AND NOT ${staysAnswerable} RETURNING id`;
    const ended = yield* sql<{ readonly id: string; readonly ended_at: number }>`
      UPDATE turns SET
        ended_at = MAX(started_at,
          (SELECT MAX(changed_at, COALESCE(last_seen + 1, 0)) FROM sessions
           WHERE id = ${sessionId})),
        end_reason = 'hostStopped', end_message = NULL, stop_reason = NULL
      WHERE session_id = ${sessionId} AND end_reason IS NULL RETURNING id, ended_at`;
    const neverBegan = yield* sql<{ readonly id: string }>`
      UPDATE turns SET never_began = 1
      WHERE session_id = ${sessionId} AND end_reason = 'hostStopped'
        AND ${shown} AND ${holdsOnlyMessagesNeverHandedOver} RETURNING id`;
    if (back.length + items.length + ended.length === 0 && !held) {
      return Option.none();
    }
    const hidden = new Set(neverBegan.map(({ id }) => id));
    const turns = ended.filter(({ id }) => !hidden.has(id));
    const endedAt = turns.reduce<number | null>(
      (latest, turn) => Math.max(latest ?? turn.ended_at, turn.ended_at),
      null,
    );
    yield* statements.writeRow(sessionId, { activityAt: endedAt, title: null });
    const change = yield* statements.nextChange(
      sessionId,
      [...new Set([...back, ...items.map((item) => item.id)])],
      turns.map((turn) => turn.id),
      held || back.length > 0 ? yield* queue.queueOf(sessionId) : null,
    );
    return Option.some(change);
  });

  // SQLite's `json_extract` gives SQL NULL for a JSON null and for a missing key, and
  // `json_set` replaces the one value at its path (https://www.sqlite.org/json1.html).
  const writeSecond = Effect.fnUntraced(function* (
    sessionId: SessionId,
    turnId: TurnId,
    after: SnapshotOutcome,
    changes: TurnChanges | null,
  ) {
    const written = yield* sql<{ readonly id: string }>`
      UPDATE turns SET snapshots = json_set(snapshots, '$.after', json(${encodeOutcome(after)})),
        changes = ${encodeChanges(changes)}
      WHERE session_id = ${sessionId} AND id = ${turnId} AND ${shown}
        AND snapshots IS NOT NULL AND json_extract(snapshots, '$.after') IS NULL
      RETURNING id`;
    return written.length === 0
      ? Option.none()
      : Option.some(yield* statements.nextChange(sessionId, [], [turnId]));
  });

  return { sessionsLeftOpen, keepsWhatItReads, closeSession, writeSecond };
};

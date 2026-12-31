import { DateTime, Option, Schema } from "effect";

import type { Database } from "../database/database.ts";
import {
  BackgroundTask,
  HarnessRequest,
  Project,
  ProjectId,
  RowTurnEnd,
  Session,
  SessionGone,
  SessionId,
  SessionItemId,
  SessionRow,
  SessionRowChanged,
  TurnEndReason,
  TurnId,
} from "../shapes.ts";
import type { ListChange } from "../shapes.ts";
import { shownTurnCondition } from "../session-records/shown-turns.ts";

export const ProjectInDatabase = Schema.Struct({
  id: ProjectId,
  folder: Schema.String,
  project_trust: Schema.Literals([0, 1]),
});

export const toProject = (record: typeof ProjectInDatabase.Type) =>
  new Project({ id: record.id, folder: record.folder, projectTrust: record.project_trust === 1 });
export const SessionInDatabase = Schema.Struct({
  id: SessionId,
  project_id: ProjectId,
  newest_change: Schema.Int,
  changed_at: Schema.Int,
});
export const RowInDatabase = Schema.Struct({
  id: SessionId,
  project_id: ProjectId,
  title: Schema.NullOr(Schema.String),
  last_activity: Schema.Int,
  /** 1 while a Turn of the Session has not ended or a Background Task of it is open, else 0. */
  working: Schema.Int,
  open_request: Schema.NullOr(SessionItemId),
  /** The Session's newest Turn that ended, when and why it ended; all null while none has. */
  turn_ended_id: Schema.NullOr(TurnId),
  turn_ended_at: Schema.NullOr(Schema.Int),
  turn_end_reason: Schema.NullOr(TurnEndReason),
  last_seen: Schema.NullOr(Schema.Int),
});
export type RowInDatabase = typeof RowInDatabase.Type;

export const toSession = (record: typeof SessionInDatabase.Type) =>
  new Session({
    id: record.id,
    projectId: record.project_id,
    newestChange: record.newest_change,
    changedAt: DateTime.makeUnsafe(record.changed_at),
  });

export const toRow = (record: RowInDatabase) =>
  new SessionRow({
    id: record.id,
    projectId: record.project_id,
    title: record.title,
    state:
      record.open_request !== null ? "waitingForUser" : record.working === 1 ? "working" : "idle",
    openRequest: record.open_request,
    lastActivity: DateTime.makeUnsafe(record.last_activity),
    turnEnd:
      record.turn_ended_id === null ||
      record.turn_ended_at === null ||
      record.turn_end_reason === null
        ? null
        : new RowTurnEnd({
            turn: record.turn_ended_id,
            at: DateTime.makeUnsafe(record.turn_ended_at),
            reason: record.turn_end_reason,
          }),
    lastSeen: record.last_seen === null ? null : DateTime.makeUnsafe(record.last_seen),
  });

const sameRow = (before: Option.Option<RowInDatabase>, after: RowInDatabase): boolean =>
  Option.isSome(before) &&
  before.value.title === after.title &&
  before.value.last_activity === after.last_activity &&
  before.value.working === after.working &&
  before.value.open_request === after.open_request &&
  before.value.turn_ended_id === after.turn_ended_id &&
  before.value.turn_ended_at === after.turn_ended_at &&
  before.value.turn_end_reason === after.turn_end_reason &&
  before.value.last_seen === after.last_seen;

/**
 * What a save changed of the Session's row: the row, when it changed, or that the Session is
 * gone, when the save removed it.
 */
export const rowChangeOf = (
  sessionId: SessionId,
  before: Option.Option<RowInDatabase>,
  after: Option.Option<RowInDatabase>,
): ReadonlyArray<ListChange> => {
  if (Option.isNone(after)) {
    return Option.isSome(before) ? [new SessionGone({ sessionId })] : [];
  }
  return sameRow(before, after.value) ? [] : [new SessionRowChanged({ row: toRow(after.value) })];
};

export const rowSource = `(SELECT s.*, s.rowid AS session_order,
    (SELECT t.id FROM turns t WHERE t.session_id = s.id AND t.end_reason IS NOT NULL
      AND ${shownTurnCondition("t")} ORDER BY t.rowid DESC LIMIT 1) AS ended_turn
    FROM sessions s) AS sessions
  LEFT JOIN turns ended ON ended.id = sessions.ended_turn`;

export const rowColumns = `sessions.id, sessions.project_id, sessions.title, sessions.last_activity,
  sessions.last_seen,
  (EXISTS (SELECT 1 FROM turns t WHERE t.session_id = sessions.id AND t.end_reason IS NULL)
    OR EXISTS (SELECT 1 FROM session_items i WHERE i.session_id = sessions.id
      AND i.kind = '${BackgroundTask.identifier}' AND i.closing IS NULL)) AS working,
  (SELECT i.id FROM session_items i WHERE i.session_id = sessions.id
    AND i.kind = '${HarnessRequest.identifier}' AND i.closing IS NULL
    ORDER BY i.position LIMIT 1) AS open_request,
  ended.id AS turn_ended_id, ended.ended_at AS turn_ended_at,
  ended.end_reason AS turn_end_reason`;

/** A Session's last activity at `now`, later than every Session's last activity so far. */
export const risingLastActivity = (sql: Database["Service"], now: number) =>
  sql`MAX(${now}, COALESCE((SELECT MAX(last_activity) FROM sessions), -1) + 1)`;

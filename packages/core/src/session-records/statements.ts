import { Clock, Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";

import type { Database } from "../database/database.ts";
import { risingLastActivity } from "../projects/rows.ts";
import { firstTitle } from "../titles.ts";
import {
  ContinuationMessage,
  HarnessRequest,
  Question,
  SessionChange,
  SessionItemId,
  TodoList,
} from "../shapes.ts";
import type { SessionId, SessionQueue, TurnId } from "../shapes.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "./changes.ts";
import {
  ConversationRow,
  encodeChanges,
  encodeContent,
  encodeHarnessStarted,
  encodeNotSent,
  encodeSnapshots,
  encodeStopReason,
  encodeUsage,
  ItemRow,
  savedKindOf,
  toItem,
  toTurn,
  TurnRow,
} from "./rows.ts";
import { shownTurnCondition } from "./shown-turns.ts";

/** Runs a step in one transaction, which keeps nothing of a step that fails. */
export const inOneStepOf =
  (sql: Database["Service"]) =>
  <A, E>(step: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.catchIf(sql.withTransaction(step), isSqlError, Effect.die);

/** What a save changes of its Session's row, read before the save is written. */
export const rowChangeOf = Effect.fnUntraced(function* (
  newItems: ReadonlyArray<ItemWrite>,
  turnEndsOrMessageQueued: boolean,
) {
  const messages = newItems.flatMap((item) =>
    item.content._tag === "UserMessage" ? [item.content.text] : [],
  );
  return {
    activityAt:
      messages.length > 0 || turnEndsOrMessageQueued ? yield* Clock.currentTimeMillis : null,
    title: messages.map(firstTitle).find((title) => title !== null) ?? null,
  };
});

export const recordStatements = (sql: Database["Service"]) => {
  const itemsOf = SqlSchema.findAll({
    Request: Schema.Struct({
      sessionId: Schema.String,
      ids: Schema.NullOr(Schema.Array(Schema.String)),
    }),
    Result: ItemRow,
    execute: ({ ids, sessionId }) =>
      sql`SELECT id, raw_id, turn_id, closing, position, subagent_id, subagent_parent_id,
            content FROM session_items
          WHERE session_id = ${sessionId}
          ${ids === null ? sql`` : sql`AND id IN ${sql.in(ids)}`}
            AND NOT (kind = ${ContinuationMessage.identifier} AND turn_id IN (
              SELECT t.id FROM turns t WHERE NOT ${sql.literal(shownTurnCondition("t"))}))
          ORDER BY position`,
  });

  const turnsOf = SqlSchema.findAll({
    Request: Schema.Struct({
      sessionId: Schema.String,
      ids: Schema.NullOr(Schema.Array(Schema.String)),
    }),
    Result: TurnRow,
    execute: ({ ids, sessionId }) =>
      sql`SELECT t.id, t.started_at, t.ended_at, t.end_reason, t.end_message, t.stop_reason,
            t.not_sent, t.usage, t.snapshots, t.changes, t.harness_started, t.permission_mode, t.stopping,
            c.id AS conversation, c.harness, c.conversation_id
          FROM turns t JOIN harness_conversations c ON c.id = t.harness_conversation_id
          WHERE t.session_id = ${sessionId} AND ${sql.literal(shownTurnCondition("t"))}
          ${ids === null ? sql`` : sql`AND t.id IN ${sql.in(ids)}`}
          ORDER BY t.started_at, t.rowid`,
  });

  const itemExists = SqlSchema.findOneOption({
    Request: Schema.Struct({ sessionId: Schema.String, id: Schema.String }),
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ id, sessionId }) =>
      sql`SELECT id FROM session_items WHERE session_id = ${sessionId} AND id = ${id}`,
  });

  const newestChange = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ newest_change: Schema.Int }),
    execute: (sessionId) => sql`SELECT newest_change FROM sessions WHERE id = ${sessionId}`,
  });

  const writeItem = (sessionId: SessionId, item: ItemWrite) =>
    sql`INSERT INTO session_items
          (session_id, id, raw_id, kind, turn_id, closing, position, subagent_id,
            subagent_parent_id, content)
        VALUES (${sessionId}, ${item.id}, ${item.rawId}, ${savedKindOf(item.content)}, ${item.turnId},
          ${item.closing},
          (SELECT COALESCE(MAX(position), -1) + 1 FROM session_items WHERE session_id = ${sessionId}),
          ${item.subagent?.id ?? null}, ${item.subagent?.parent ?? null},
          ${encodeContent(item.content)})
        ON CONFLICT (session_id, id) DO UPDATE SET
          raw_id = excluded.raw_id, closing = excluded.closing, content = excluded.content`;

  const writeTurn = (sessionId: SessionId, turn: TurnWrite) =>
    sql`INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at,
          end_reason, end_message, stop_reason, not_sent, usage, snapshots, changes,
          harness_started, permission_mode, continues)
        VALUES (${turn.id}, ${sessionId}, ${turn.conversation}, ${turn.startedAt},
          ${turn.end?.at ?? null}, ${turn.end?.reason ?? null}, ${turn.end?.message ?? null},
          ${encodeStopReason(turn.end?.stopReason ?? null)},
          ${encodeNotSent(turn.end?.notSent ?? null)}, ${encodeUsage(turn.usage)},
          ${encodeSnapshots(turn.snapshots)}, ${encodeChanges(turn.changes)},
          ${encodeHarnessStarted(turn.harnessStarted)}, ${turn.permissionMode},
          ${turn.continues ?? null})
        ON CONFLICT (id) DO UPDATE SET
          harness_conversation_id = excluded.harness_conversation_id,
          ended_at = excluded.ended_at, end_reason = excluded.end_reason,
          end_message = excluded.end_message, stop_reason = excluded.stop_reason,
          not_sent = excluded.not_sent,
          usage = excluded.usage, snapshots = excluded.snapshots, changes = excluded.changes,
          harness_started = excluded.harness_started, permission_mode = excluded.permission_mode`;

  const markStopping = (sessionId: SessionId, turn: TurnId) =>
    Effect.map(
      sql<{ readonly id: TurnId }>`
        UPDATE turns SET stopping = 1
        WHERE session_id = ${sessionId} AND id = ${turn} AND stopping = 0 RETURNING id`,
      (rows) => rows.map(({ id }) => id),
    );

  const endsATurn = Effect.fnUntraced(function* (
    sessionId: SessionId,
    turns: ReadonlyArray<TurnWrite>,
  ) {
    const ending = turns.flatMap((turn) => (turn.end === null ? [] : [turn.id]));
    if (ending.length === 0) {
      return false;
    }
    const endedBefore = yield* sql<{ readonly id: string }>`
      SELECT id FROM turns WHERE session_id = ${sessionId} AND id IN ${sql.in(ending)}
        AND end_reason IS NOT NULL`;
    return endedBefore.length < ending.length;
  });

  const writeRow = Effect.fnUntraced(function* (
    sessionId: SessionId,
    change: { readonly activityAt: number | null; readonly title: string | null },
  ) {
    if (change.activityAt !== null) {
      yield* sql`UPDATE sessions SET last_activity = ${risingLastActivity(sql, change.activityAt)}
                 WHERE id = ${sessionId}`;
    }
    if (change.title === null) {
      return null;
    }
    const titled = yield* sql<{ readonly title: string }>`
      UPDATE sessions SET title = ${change.title}, title_revision = title_revision + 1
      WHERE id = ${sessionId} AND title IS NULL AND title_set_by_user = 0
      RETURNING title`;
    return titled[0]?.title ?? null;
  });

  const writeConversation = (sessionId: SessionId, conversation: ConversationWrite) =>
    sql`INSERT INTO harness_conversations (id, session_id, harness, conversation_id, resume_at)
        VALUES (${conversation.id}, ${sessionId}, ${conversation.harness},
          ${conversation.conversationId}, ${conversation.resumeAt})
        ON CONFLICT (id) DO UPDATE SET conversation_id = excluded.conversation_id,
          resume_at = excluded.resume_at`;

  const newestConversation = SqlSchema.findOneOption({
    Request: Schema.Struct({ sessionId: Schema.String, harness: Schema.String }),
    Result: ConversationRow,
    execute: ({ harness, sessionId }) =>
      sql`SELECT c.id, c.harness, c.conversation_id, c.resume_at, c.name_written,
            s.title, s.title_revision, s.title_given_up
          FROM harness_conversations c JOIN sessions s ON s.id = c.session_id
          WHERE c.session_id = ${sessionId} AND c.harness = ${harness}
          ORDER BY c.rowid DESC LIMIT 1`,
  });

  const openTurn = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ id: Schema.String }),
    execute: (sessionId) =>
      sql`SELECT id FROM turns WHERE session_id = ${sessionId} AND end_reason IS NULL LIMIT 1`,
  });

  const openRequest = SqlSchema.findOneOption({
    Request: Schema.Struct({
      sessionId: Schema.String,
      besides: Schema.Array(Schema.String),
    }),
    Result: Schema.Struct({ id: SessionItemId }),
    execute: ({ besides, sessionId }) =>
      sql`SELECT id FROM session_items WHERE session_id = ${sessionId}
            AND kind = ${HarnessRequest.identifier} AND closing IS NULL
            AND id NOT IN ${sql.in(besides)} LIMIT 1`,
  });

  const openRequestOf = (sessionId: SessionId, besides: ReadonlyArray<SessionItemId> = []) =>
    Effect.map(
      openRequest({ sessionId, besides }),
      Option.map(({ id }) => id),
    );

  const openQuestionRows = SqlSchema.findAll({
    Request: Schema.String,
    Result: ItemRow,
    execute: (sessionId) =>
      sql`SELECT i.id, i.raw_id, i.turn_id, i.closing, i.position, i.subagent_id,
            i.subagent_parent_id, i.content
          FROM session_items i JOIN turns t ON t.id = i.turn_id
          WHERE i.session_id = ${sessionId} AND i.kind = ${HarnessRequest.identifier}
            AND i.closing IS NULL AND i.content ->> '$.request._tag' = ${Question.identifier}
            AND t.end_reason IS NOT NULL
          ORDER BY i.position`,
  });

  const openQuestionsOfEndedTurns = (sessionId: SessionId) =>
    Effect.map(openQuestionRows(sessionId), (rows) => rows.map(toItem));

  const newestTodoList = SqlSchema.findOneOption({
    Request: Schema.Struct({ sessionId: Schema.String, conversation: Schema.String }),
    Result: Schema.Struct({ content: Schema.fromJsonString(TodoList) }),
    execute: ({ conversation, sessionId }) =>
      sql`SELECT i.content FROM session_items i JOIN turns t ON t.id = i.turn_id
          WHERE i.session_id = ${sessionId} AND i.kind = ${TodoList.identifier}
            AND i.subagent_id IS NULL AND t.harness_conversation_id = ${conversation}
          ORDER BY i.position DESC LIMIT 1`,
  });

  const nextNumber = Effect.fnUntraced(function* (sessionId: SessionId) {
    const now = yield* Clock.currentTimeMillis;
    yield* sql`UPDATE sessions SET newest_change = newest_change + 1,
                 changed_at = MAX(${now}, COALESCE((SELECT MAX(changed_at) FROM sessions), -1) + 1)
               WHERE id = ${sessionId}`;
    return (yield* newestChange(sessionId)).newest_change;
  });

  const savedItems = (sessionId: SessionId, ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.succeed([])
      : Effect.map(itemsOf({ sessionId, ids }), (rows) => rows.map(toItem));

  const savedTurns = (sessionId: SessionId, ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.succeed([])
      : Effect.map(turnsOf({ sessionId, ids }), (rows) => rows.map(toTurn));

  const nextChange = Effect.fnUntraced(function* (
    sessionId: SessionId,
    itemIds: ReadonlyArray<string>,
    turnIds: ReadonlyArray<string>,
    queue: SessionQueue | null = null,
  ) {
    return new SessionChange({
      number: yield* nextNumber(sessionId),
      items: yield* savedItems(sessionId, itemIds),
      turns: yield* savedTurns(sessionId, turnIds),
      queue,
    });
  });

  const sessionHere = Effect.fnUntraced(function* (sessionId: SessionId) {
    const found = yield* sql<{ readonly id: string }>`
      SELECT id FROM sessions WHERE id = ${sessionId}`;
    return found.length > 0;
  });

  const removeWhole = Effect.fnUntraced(function* (sessionId: SessionId) {
    yield* sql`DELETE FROM receipts WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM owed_work WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM queued_messages WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM message_hand_overs WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM session_items WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM turns WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM harness_conversations WHERE session_id = ${sessionId}`;
    yield* sql`DELETE FROM harness_option_picks WHERE session_id = ${sessionId}`;
    const removed = yield* sql<{ readonly id: string }>`
      DELETE FROM sessions WHERE id = ${sessionId} RETURNING id`;
    if (removed.length === 0) {
      return false;
    }
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO deleted_sessions (id, deleted_at) VALUES (${sessionId}, ${now})
               ON CONFLICT (id) DO NOTHING`;
    return true;
  });

  return {
    itemsOf,
    turnsOf,
    itemExists,
    writeItem,
    writeTurn,
    markStopping,
    endsATurn,
    writeRow,
    writeConversation,
    newestConversation,
    openTurn,
    openRequestOf,
    openQuestionsOfEndedTurns,
    newestTodoList,
    newestChange,
    nextChange,
    sessionHere,
    removeWhole,
  };
};

export type RecordStatements = ReturnType<typeof recordStatements>;

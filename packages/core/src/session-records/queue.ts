import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import type { Fragment } from "effect/sql/Statement";

import type { Database } from "../database/database.ts";
import {
  OptionPicks,
  QueuedMessage,
  QueuedMessageId,
  SessionQueue,
  StoredImage,
  UserMessage,
} from "../shapes.ts";
import type { QueueMove, SessionId } from "../shapes.ts";
import type { QueueChange, SentWith } from "./changes.ts";

const Images = Schema.fromJsonString(Schema.Array(StoredImage));
const Picks = Schema.fromJsonString(OptionPicks);

const QueuedRow = Schema.Struct({
  id: QueuedMessageId,
  text: Schema.String,
  images: Images,
  sent_by: Schema.String,
  picks: Picks,
  plan: Schema.Literals([0, 1]),
  waits_for_background_tasks: Schema.Literals([0, 1]),
  skips_hold: Schema.Literals([0, 1]),
});

/** A Queued Message with what the Session was set to when it was sent. */
export interface WaitingMessage extends SentWith {
  readonly message: QueuedMessage;
}

export interface NextOfQueue {
  /** Whether only a message that skips the hold may go, also where the queue is not held. */
  readonly ordinaryOnesWait: boolean;
}

const toQueued = (row: typeof QueuedRow.Type) =>
  new QueuedMessage({
    id: row.id,
    text: row.text,
    images: row.images,
    sentBy: row.sent_by,
    waitsForBackgroundTasks: row.waits_for_background_tasks === 1,
  });

const toWaiting = (row: typeof QueuedRow.Type): WaitingMessage => ({
  message: toQueued(row),
  picks: row.picks,
  plan: row.plan === 1,
});

const encodeImages = Schema.encodeSync(Images);
export const encodePicks = Schema.encodeSync(Picks);

const everyPlace = (sql: Database["Service"], sessionId: SessionId) =>
  sql`(SELECT place FROM queued_messages WHERE session_id = ${sessionId}
       UNION ALL SELECT place FROM message_hand_overs WHERE session_id = ${sessionId})`;

const nextPlace = (sql: Database["Service"], sessionId: SessionId) =>
  sql`(SELECT COALESCE(MAX(place), 0) + 1 FROM ${everyPlace(sql, sessionId)})`;

const placeBeforeAll = (sql: Database["Service"], sessionId: SessionId) =>
  sql`(SELECT MIN(place) - 1 FROM ${everyPlace(sql, sessionId)})`;

/**
 * The place a message keeps on its way to a Harness, where it stands again if it comes back from its
 * Turn: the one it waited in, or the one after every message sent to the Session before.
 */
export const placeKept = (
  sql: Database["Service"],
  sessionId: SessionId,
  queuedAs: QueuedMessageId | null,
) =>
  queuedAs === null
    ? nextPlace(sql, sessionId)
    : sql`(SELECT place FROM queued_messages
           WHERE session_id = ${sessionId} AND id = ${queuedAs})`;

const placeOfTheFirst = (sql: Database["Service"], sessionId: SessionId) =>
  sql`(SELECT COALESCE(MIN(place), 1) FROM queued_messages WHERE session_id = ${sessionId})`;

const rowsOf = <A, E>(...updates: ReadonlyArray<Effect.Effect<ReadonlyArray<A>, E>>) =>
  Effect.map(Effect.all(updates), (rows) => rows.flat());

const holdsOrReleases = ({ _tag }: QueueChange) => _tag === "Held" || _tag === "Released";

/** The Session's Queued Messages and whether they are held, in the Core's database. */
export const queueStatements = (sql: Database["Service"]) => {
  const columns = sql.literal(
    "id, text, images, sent_by, picks, plan, waits_for_background_tasks, skips_hold",
  );

  const inOrder = (sessionId: string) =>
    sql`SELECT ${columns} FROM queued_messages WHERE session_id = ${sessionId} ORDER BY place`;

  const waiting = SqlSchema.findAll({
    Request: Schema.String,
    Result: QueuedRow,
    execute: inOrder,
  });

  const first = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: QueuedRow,
    execute: (sessionId) => sql`${inOrder(sessionId)} LIMIT 1`,
  });

  const firstSkipping = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: QueuedRow,
    execute: (sessionId) =>
      sql`SELECT ${columns} FROM queued_messages
          WHERE session_id = ${sessionId} AND skips_hold = 1 ORDER BY place LIMIT 1`,
  });

  const one = SqlSchema.findOneOption({
    Request: Schema.Struct({ sessionId: Schema.String, id: Schema.String }),
    Result: QueuedRow,
    execute: ({ id, sessionId }) =>
      sql`SELECT ${columns} FROM queued_messages WHERE session_id = ${sessionId} AND id = ${id}`,
  });

  const heldRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ queue_held: Schema.Literals([0, 1]) }),
    execute: (sessionId) => sql`SELECT queue_held FROM sessions WHERE id = ${sessionId}`,
  });

  const isHeld = (sessionId: SessionId) =>
    Effect.map(
      heldRow(sessionId),
      Option.exists(({ queue_held }) => queue_held === 1),
    );

  const queueOf = Effect.fnUntraced(function* (sessionId: SessionId) {
    const rows = yield* waiting(sessionId);
    return new SessionQueue({
      held: rows.some(({ skips_hold }) => skips_hold === 0) && (yield* isHeld(sessionId)),
      messages: rows.map(toQueued),
    });
  });

  const nextOf = Effect.fnUntraced(function* (sessionId: SessionId, which?: NextOfQueue) {
    const next =
      which?.ordinaryOnesWait === true || (yield* isHeld(sessionId)) ? firstSkipping : first;
    return Option.map(yield* next(sessionId), toWaiting);
  });

  const messageOf = (sessionId: SessionId, id: QueuedMessageId) =>
    Effect.map(one({ sessionId, id }), Option.map(toWaiting));

  const wasSent = (sessionId: SessionId, id: QueuedMessageId) =>
    Effect.map(
      sql`SELECT 1 FROM session_items
          WHERE session_id = ${sessionId} AND content ->> '$.queuedAs' = ${id} LIMIT 1`,
      (rows) => rows.length > 0,
    );

  const setHeld = (sessionId: SessionId, held: 0 | 1) =>
    sql`UPDATE sessions SET queue_held = ${held}
        WHERE id = ${sessionId} AND queue_held <> ${held} RETURNING id`;

  const letNoneSkipTheHold = (sessionId: SessionId) =>
    sql`UPDATE queued_messages SET skips_hold = 0
        WHERE session_id = ${sessionId} AND skips_hold = 1 RETURNING id`;

  const places = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ id: QueuedMessageId, place: Schema.Int }),
    execute: (sessionId) =>
      sql`SELECT id, place FROM queued_messages WHERE session_id = ${sessionId} ORDER BY place`,
  });

  const placeAt = (sessionId: SessionId, id: QueuedMessageId, place: number) =>
    sql`UPDATE queued_messages SET place = ${place}
        WHERE session_id = ${sessionId} AND id = ${id} RETURNING id`;

  const swapWithNeighbour = Effect.fnUntraced(function* (
    sessionId: SessionId,
    id: QueuedMessageId,
    move: QueueMove,
  ) {
    const waiting = yield* places(sessionId);
    const at = waiting.findIndex((message) => message.id === id);
    const moving = waiting[at];
    const neighbour = at === -1 ? undefined : waiting[move === "up" ? at - 1 : at + 1];
    return moving === undefined || neighbour === undefined
      ? []
      : yield* Effect.andThen(
          placeAt(sessionId, neighbour.id, moving.place),
          placeAt(sessionId, moving.id, neighbour.place),
        );
  });

  const moveToTheFront = Effect.fnUntraced(function* (sessionId: SessionId, id: QueuedMessageId) {
    const [front] = yield* places(sessionId);
    return front === undefined || front.id === id
      ? []
      : yield* sql`UPDATE queued_messages SET place = ${placeBeforeAll(sql, sessionId)}
                   WHERE session_id = ${sessionId} AND id = ${id} RETURNING id`;
  });

  const queueFromTheirItems = (sessionId: SessionId, place: Fragment, which: Fragment) =>
    sql<{ readonly id: string }>`
      INSERT INTO queued_messages (session_id, id, place, text, images, sent_by, picks, plan)
      SELECT h.session_id, h.item_id, ${place}, i.content ->> '$.text',
        i.content -> '$.images', i.content ->> '$.sentBy', h.picks, h.plan
      FROM message_hand_overs h
        JOIN session_items i ON i.session_id = h.session_id AND i.id = h.item_id
      WHERE h.session_id = ${sessionId} AND ${which}
      RETURNING id`;

  const writeOne = (sessionId: SessionId, change: QueueChange) => {
    switch (change._tag) {
      case "AddedLast": {
        const { id, images, picks, plan, sentBy, text } = change.message;
        return sql`INSERT INTO queued_messages
              (session_id, id, place, text, images, sent_by, picks, plan, skips_hold)
            VALUES (${sessionId}, ${id}, ${nextPlace(sql, sessionId)}, ${text},
              ${encodeImages(images)}, ${sentBy}, ${encodePicks(picks)}, ${plan ? 1 : 0},
              ${change.skipsHold === true ? 1 : 0})
            RETURNING id`;
      }
      case "BackFromItsTurn":
        return queueFromTheirItems(sessionId, sql`h.place`, sql`h.item_id = ${change.item}`);
      case "Edited":
        return sql`UPDATE queued_messages
                   SET text = ${change.text}, images = ${encodeImages(change.images)}
                   WHERE session_id = ${sessionId} AND id = ${change.message} RETURNING id`;
      case "Moved":
        return change.to === "front"
          ? moveToTheFront(sessionId, change.message)
          : swapWithNeighbour(sessionId, change.message, change.to);
      case "Taken":
      case "Removed":
        return sql`DELETE FROM queued_messages
                   WHERE session_id = ${sessionId} AND id = ${change.message} RETURNING id`;
      case "Held":
        return rowsOf(
          setHeld(sessionId, 1),
          letNoneSkipTheHold(sessionId),
          sql`UPDATE queued_messages SET waits_for_background_tasks = 1
              WHERE session_id = ${sessionId} AND id = ${change.byWaitingForTasks}
                AND waits_for_background_tasks = 0 RETURNING id`,
        );
      case "Released":
        return rowsOf(
          setHeld(sessionId, 0),
          sql`UPDATE queued_messages SET waits_for_background_tasks = 0
              WHERE session_id = ${sessionId} AND waits_for_background_tasks = 1 RETURNING id`,
        );
    }
  };

  const writeAndReadIfChanged = Effect.fnUntraced(function* (
    sessionId: SessionId,
    changes: ReadonlyArray<QueueChange>,
  ) {
    let holdChanged = false;
    let messagesChanged = false;
    for (const change of changes) {
      const changed = (yield* writeOne(sessionId, change)).length > 0;
      if (holdsOrReleases(change)) {
        holdChanged ||= changed;
      } else {
        messagesChanged ||= changed;
      }
    }
    if (!holdChanged && !messagesChanged) {
      return null;
    }
    const now = yield* queueOf(sessionId);
    return messagesChanged || now.messages.length > 0 ? now : null;
  });

  // Only what provably never reached the Harness may be sent later (ADR 0025).
  const neverHandedInATurn = (which: Fragment) => sql`
    i.kind = ${UserMessage.identifier} AND h.handing_at IS NULL AND h.confirmed_at IS NULL
      AND (i.closing IS NULL
        OR (i.closing = 'cancelled' AND (i.content ->> '$.backInQueue') IS NOT 1))
      AND EXISTS (SELECT 1 FROM turns t WHERE t.id = i.turn_id AND ${which})`;

  const sentIntoIt = sql`(t.harness_started IS NOT NULL OR EXISTS (
    SELECT 1 FROM session_items earlier
    WHERE earlier.session_id = i.session_id AND earlier.turn_id = i.turn_id
      AND earlier.kind = ${UserMessage.identifier} AND earlier.position < i.position))`;

  // The message that started a Turn stays with it where the user stopped it, and where it ended by
  // itself, which has told of that message as the Host's own stop has not (#106).
  const returnsToItsPlace = neverHandedInATurn(sql`t.stopping = 1 AND ${sentIntoIt}`);
  const returnsToTheFront = neverHandedInATurn(sql`t.stopping = 0
    AND (i.closing IS NULL OR t.end_reason = 'hostStopped' OR ${sentIntoIt})`);

  const sessionsToSortOut = sql`
    SELECT h.session_id FROM message_hand_overs h
      JOIN session_items i ON i.session_id = h.session_id AND i.id = h.item_id
    WHERE (${returnsToItsPlace}) OR (${returnsToTheFront})
    UNION SELECT q.session_id FROM queued_messages q JOIN sessions s ON s.id = q.session_id
    WHERE s.queue_held = 0 OR q.skips_hold = 1`;

  // After a Stop as `BackFromItsTurn` has it (#105), else as Orca places what it recovers (#106). The
  // front is that of the queue with those already back in their places.
  const takeBackNeverHanded = Effect.fnUntraced(function* (sessionId: SessionId) {
    const inPlace = yield* queueFromTheirItems(sessionId, sql`h.place`, returnsToItsPlace);
    const inFront = yield* queueFromTheirItems(
      sessionId,
      sql`${placeOfTheFirst(sql, sessionId)} - ROW_NUMBER() OVER (ORDER BY i.position DESC)`,
      returnsToTheFront,
    );
    const ids = [...inPlace, ...inFront].map(({ id }) => id);
    if (ids.length > 0) {
      yield* sql`UPDATE session_items SET content = json_set(content, '$.backInQueue', json('true'))
                 WHERE session_id = ${sessionId} AND id IN ${sql.in(ids)}`;
    }
    return ids;
  });

  const holdIfAnyWaits = (sessionId: SessionId) =>
    Effect.map(
      rowsOf(
        sql`UPDATE sessions SET queue_held = 1
            WHERE id = ${sessionId} AND queue_held = 0
              AND EXISTS (SELECT 1 FROM queued_messages WHERE session_id = ${sessionId})
            RETURNING id`,
        letNoneSkipTheHold(sessionId),
      ),
      (rows) => rows.length > 0,
    );

  return {
    queueOf,
    nextOf,
    messageOf,
    wasSent,
    writeAndReadIfChanged,
    sessionsToSortOut,
    takeBackNeverHanded,
    holdIfAnyWaits,
  };
};

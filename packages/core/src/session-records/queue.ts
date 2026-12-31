import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import {
  OptionPicks,
  QueuedMessage,
  QueuedMessageId,
  SessionQueue,
  StoredImage,
} from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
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
});

/** A Queued Message with what the Session was set to when it was sent. */
export interface NextQueued extends SentWith {
  readonly message: QueuedMessage;
}

const toQueued = (row: typeof QueuedRow.Type) =>
  new QueuedMessage({
    id: row.id,
    text: row.text,
    images: row.images,
    sentBy: row.sent_by,
    waitsForBackgroundTasks: row.waits_for_background_tasks === 1,
  });

const encodeImages = Schema.encodeSync(Images);
export const encodePicks = Schema.encodeSync(Picks);

/**
 * The place after every message sent to the Session before, of those waiting and those that went
 * into a Turn: one that comes back from its Turn stands where it was sent.
 */
export const nextPlace = (sql: Database["Service"], sessionId: SessionId) =>
  sql`(SELECT COALESCE(MAX(place), 0) + 1 FROM (
        SELECT place FROM queued_messages WHERE session_id = ${sessionId}
        UNION ALL SELECT place FROM message_hand_overs WHERE session_id = ${sessionId}))`;

const holdsOrReleases = ({ _tag }: QueueChange) => _tag === "Held" || _tag === "Released";

/** The Session's Queued Messages and whether they are held, in the Core's database. */
export const queueStatements = (sql: Database["Service"]) => {
  const inOrder = (sessionId: string) =>
    sql`SELECT id, text, images, sent_by, picks, plan, waits_for_background_tasks
        FROM queued_messages WHERE session_id = ${sessionId} ORDER BY place`;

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
    const messages = (yield* waiting(sessionId)).map(toQueued);
    return new SessionQueue({
      held: messages.length > 0 && (yield* isHeld(sessionId)),
      messages,
    });
  });

  const nextOf = Effect.fnUntraced(function* (sessionId: SessionId) {
    if (yield* isHeld(sessionId)) {
      return Option.none<NextQueued>();
    }
    return Option.map(yield* first(sessionId), (next): NextQueued => ({
      message: toQueued(next),
      picks: next.picks,
      plan: next.plan === 1,
    }));
  });

  const setHeld = (sessionId: SessionId, held: 0 | 1) =>
    sql`UPDATE sessions SET queue_held = ${held}
        WHERE id = ${sessionId} AND queue_held <> ${held} RETURNING id`;

  const writeOne = (sessionId: SessionId, change: QueueChange) => {
    switch (change._tag) {
      case "AddedLast": {
        const { id, images, picks, plan, sentBy, text } = change.message;
        return sql`INSERT INTO queued_messages
              (session_id, id, place, text, images, sent_by, picks, plan)
            VALUES (${sessionId}, ${id}, ${nextPlace(sql, sessionId)}, ${text},
              ${encodeImages(images)}, ${sentBy}, ${encodePicks(picks)}, ${plan ? 1 : 0})
            RETURNING id`;
      }
      case "BackFromItsTurn":
        return sql`INSERT INTO queued_messages
              (session_id, id, place, text, images, sent_by, picks, plan)
            SELECT h.session_id, h.item_id, h.place, i.content ->> '$.text',
              i.content -> '$.images', i.content ->> '$.sentBy', h.picks, h.plan
            FROM message_hand_overs h
              JOIN session_items i ON i.session_id = h.session_id AND i.id = h.item_id
            WHERE h.session_id = ${sessionId} AND h.item_id = ${change.item}
            RETURNING id`;
      case "Taken":
        return sql`DELETE FROM queued_messages
                   WHERE session_id = ${sessionId} AND id = ${change.message} RETURNING id`;
      case "Held":
        return Effect.zipWith(
          setHeld(sessionId, 1),
          sql`UPDATE queued_messages SET waits_for_background_tasks = 1
              WHERE session_id = ${sessionId} AND id = ${change.byWaitingForTasks}
                AND waits_for_background_tasks = 0 RETURNING id`,
          (held, waits) => [...held, ...waits],
        );
      case "Released":
        return Effect.zipWith(
          setHeld(sessionId, 0),
          sql`UPDATE queued_messages SET waits_for_background_tasks = 0
              WHERE session_id = ${sessionId} AND waits_for_background_tasks = 1 RETURNING id`,
          (released, waits) => [...released, ...waits],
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

  const holdEach = sql`UPDATE sessions SET queue_held = 1
                       WHERE id IN (SELECT session_id FROM queued_messages)`;

  return { queueOf, nextOf, writeAndReadIfChanged, holdEach };
};

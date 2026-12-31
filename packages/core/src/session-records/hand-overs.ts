import { Clock, Effect } from "effect";

import type { Database } from "../database/database.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import type { ItemWrite, SentWith } from "./changes.ts";
import { encodePicks, placeKept } from "./queue.ts";

/** The two marks of each message on its way to a Harness (ADR 0025), the user's or DM Bench's own. */
export const handOverStatements = (sql: Database["Service"]) => {
  const unmarked = (
    sessionId: SessionId,
    newItems: ReadonlyArray<ItemWrite>,
    sentWith: SentWith | undefined,
  ) =>
    Effect.forEach(
      newItems.flatMap(({ content, id }) =>
        content._tag === "UserMessage" ? [{ id, queuedAs: content.queuedAs }] : [],
      ),
      ({ id, queuedAs }) =>
        sql`INSERT INTO message_hand_overs (session_id, item_id, place, picks, plan)
            VALUES (${sessionId}, ${id}, ${placeKept(sql, sessionId, queuedAs)}, 
              ${sentWith === undefined ? null : encodePicks(sentWith.picks)},
              ${sentWith === undefined ? null : sentWith.plan ? 1 : 0})`,
      { discard: true },
    ).pipe(
      Effect.andThen(
        Effect.forEach(
          newItems.filter(({ content }) => content._tag === "ContinuationMessage"),
          ({ id }) =>
            sql`INSERT INTO message_hand_overs (session_id, item_id) VALUES (${sessionId}, ${id})`,
          { discard: true },
        ),
      ),
    );

  const handing = (sessionId: SessionId, id: SessionItemId) =>
    Effect.flatMap(
      Clock.currentTimeMillis,
      (now) => sql`UPDATE message_hand_overs SET handing_at = ${now}
                   WHERE session_id = ${sessionId} AND item_id = ${id}`,
    ).pipe(Effect.asVoid, Effect.orDie);

  const neverRead = (sessionId: SessionId, id: SessionItemId) =>
    sql`UPDATE message_hand_overs SET handing_at = NULL
        WHERE session_id = ${sessionId} AND item_id = ${id}`.pipe(Effect.asVoid, Effect.orDie);

  const confirmed = (sessionId: SessionId, ids: ReadonlyArray<SessionItemId>) =>
    ids.length === 0
      ? Effect.void
      : Effect.flatMap(
          Clock.currentTimeMillis,
          (now) => sql`UPDATE message_hand_overs SET confirmed_at = ${now}
                       WHERE session_id = ${sessionId} AND item_id IN ${sql.in(ids)}`,
        );

  return { unmarked, handing, neverRead, confirmed };
};

/**
 * The Session Records as the Core keeps them in its database: the Session Items, the Turns
 * and the Harness Conversations of each Session. Every save is one change of its Session,
 * numbered one more than the change before it, and Clients are told after the save.
 */
import {
  Clock,
  Context,
  Data,
  DateTime,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { Projects } from "./projects.ts";
import {
  ItemClosing,
  ItemContent,
  SessionChange,
  SessionItem,
  SessionItemId,
  SessionNotFound,
  Turn,
  TurnConversation,
  TurnEnd,
  TurnEndReason,
  TurnId,
  WholeSession,
} from "./shapes.ts";
import type { SessionId, SessionUpdate } from "./shapes.ts";

/** A Session Item as it is to be saved; its place in the order is given at its first save. */
export interface ItemWrite {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly turnId: TurnId | null;
  readonly closing: ItemClosing | null;
  readonly content: ItemContent;
}

/** A Turn as it is to be saved, on the Harness Conversation with the id `conversation`. */
export interface TurnWrite {
  readonly id: TurnId;
  readonly conversation: string;
  /** Milliseconds since 1970. */
  readonly startedAt: number;
  readonly end: {
    readonly at: number;
    readonly reason: TurnEndReason;
    readonly message: string | null;
  } | null;
}

/** A Harness Conversation of a Session, by DM Bench's own id for it. */
export interface ConversationWrite {
  readonly id: string;
  readonly harness: string;
  /** The Harness's own id of the conversation, once the Harness has named it. */
  readonly conversationId: string | null;
}

/** What one save changes. `newItems` must not be in the Session yet. */
export interface Changes {
  readonly conversations?: ReadonlyArray<ConversationWrite>;
  readonly turns?: ReadonlyArray<TurnWrite>;
  readonly items?: ReadonlyArray<ItemWrite>;
  readonly newItems?: ReadonlyArray<ItemWrite>;
}

/** A Session Item that was to be new already is in its Session. */
export class ItemIdTaken extends Data.TaggedError("ItemIdTaken")<{
  readonly id: SessionItemId;
}> {}

const ItemRow = Schema.Struct({
  id: SessionItemId,
  raw_id: Schema.NullOr(Schema.String),
  turn_id: Schema.NullOr(TurnId),
  closing: Schema.NullOr(ItemClosing),
  position: Schema.Int,
  content: Schema.fromJsonString(ItemContent),
});

const TurnRow = Schema.Struct({
  id: TurnId,
  started_at: Schema.Int,
  ended_at: Schema.NullOr(Schema.Int),
  end_reason: Schema.NullOr(TurnEndReason),
  end_message: Schema.NullOr(Schema.String),
  harness: Schema.String,
  conversation_id: Schema.NullOr(Schema.String),
});

const toItem = (row: typeof ItemRow.Type) =>
  new SessionItem({
    id: row.id,
    rawId: row.raw_id,
    turnId: row.turn_id,
    closing: row.closing,
    position: row.position,
    content: row.content,
  });

const toTurn = (row: typeof TurnRow.Type) =>
  new Turn({
    id: row.id,
    conversation: new TurnConversation({
      harness: row.harness,
      conversationId: row.conversation_id,
    }),
    startedAt: DateTime.makeUnsafe(row.started_at),
    end:
      row.ended_at === null || row.end_reason === null
        ? null
        : new TurnEnd({
            at: DateTime.makeUnsafe(row.ended_at),
            reason: row.end_reason,
            message: row.end_message,
          }),
  });

const encodeContent = Schema.encodeSync(Schema.fromJsonString(ItemContent));

interface Published {
  readonly sessionId: SessionId;
  readonly change: SessionChange;
}

export class SessionRecords extends Context.Service<
  SessionRecords,
  {
    /** Saves the changes as the Session's next change and tells the Clients after the save. */
    readonly save: (
      sessionId: SessionId,
      changes: Changes,
    ) => Effect.Effect<SessionChange, ItemIdTaken>;
    /** The whole Session as saved, then every later saved change in order. */
    readonly open: (sessionId: SessionId) => Stream.Stream<SessionUpdate, SessionNotFound>;
  }
>()("dm-bench/core/SessionRecords") {
  static readonly layer = Layer.effect(
    SessionRecords,
    Effect.gen(function* () {
      const sql = yield* Database;
      const projects = yield* Projects;
      const published = yield* PubSub.unbounded<Published>();
      // One save at a time, told to the Clients in the order of the numbers.
      const saving = yield* Semaphore.make(1);

      const itemsOf = SqlSchema.findAll({
        Request: Schema.Struct({
          sessionId: Schema.String,
          ids: Schema.NullOr(Schema.Array(Schema.String)),
        }),
        Result: ItemRow,
        execute: ({ ids, sessionId }) =>
          sql`SELECT id, raw_id, turn_id, closing, position, content FROM session_items
              WHERE session_id = ${sessionId}
              ${ids === null ? sql`` : sql`AND id IN ${sql.in(ids)}`}
              ORDER BY position`,
      });
      const turnsOf = SqlSchema.findAll({
        Request: Schema.Struct({
          sessionId: Schema.String,
          ids: Schema.NullOr(Schema.Array(Schema.String)),
        }),
        Result: TurnRow,
        execute: ({ ids, sessionId }) =>
          sql`SELECT t.id, t.started_at, t.ended_at, t.end_reason, t.end_message,
                c.harness, c.conversation_id
              FROM turns t JOIN harness_conversations c ON c.id = t.harness_conversation_id
              WHERE t.session_id = ${sessionId}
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
              (session_id, id, raw_id, kind, turn_id, closing, position, content)
            VALUES (${sessionId}, ${item.id}, ${item.rawId}, ${item.content._tag}, ${item.turnId},
              ${item.closing},
              (SELECT COALESCE(MAX(position), -1) + 1 FROM session_items WHERE session_id = ${sessionId}),
              ${encodeContent(item.content)})
            ON CONFLICT (session_id, id) DO UPDATE SET
              raw_id = excluded.raw_id, closing = excluded.closing, content = excluded.content`;

      const writeTurn = (sessionId: SessionId, turn: TurnWrite) =>
        sql`INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at,
              end_reason, end_message)
            VALUES (${turn.id}, ${sessionId}, ${turn.conversation}, ${turn.startedAt},
              ${turn.end?.at ?? null}, ${turn.end?.reason ?? null}, ${turn.end?.message ?? null})
            ON CONFLICT (id) DO UPDATE SET ended_at = excluded.ended_at,
              end_reason = excluded.end_reason, end_message = excluded.end_message`;

      const writeConversation = (sessionId: SessionId, conversation: ConversationWrite) =>
        sql`INSERT INTO harness_conversations (id, session_id, harness, conversation_id)
            VALUES (${conversation.id}, ${sessionId}, ${conversation.harness},
              ${conversation.conversationId})
            ON CONFLICT (id) DO UPDATE SET conversation_id = excluded.conversation_id`;

      const refuseTaken = Effect.fnUntraced(function* (
        sessionId: SessionId,
        items: ReadonlyArray<ItemWrite>,
      ) {
        for (const item of items) {
          if (Option.isSome(yield* itemExists({ sessionId, id: item.id }))) {
            return yield* new ItemIdTaken({ id: item.id });
          }
        }
      });

      // The Session's next number, and its date, which keeps rising as a new Session's does.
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

      const write = Effect.fnUntraced(function* (sessionId: SessionId, changes: Changes) {
        const newItems = changes.newItems ?? [];
        yield* refuseTaken(sessionId, newItems);
        const items = [...newItems, ...(changes.items ?? [])];
        const turns = changes.turns ?? [];
        yield* Effect.forEach(changes.conversations ?? [], (conversation) =>
          writeConversation(sessionId, conversation),
        );
        yield* Effect.forEach(turns, (turn) => writeTurn(sessionId, turn));
        yield* Effect.forEach(items, (item) => writeItem(sessionId, item));
        return new SessionChange({
          number: yield* nextNumber(sessionId),
          items: yield* savedItems(
            sessionId,
            items.map((item) => item.id),
          ),
          turns: yield* savedTurns(
            sessionId,
            turns.map((turn) => turn.id),
          ),
        });
      });

      // A change that is saved is also told, also when the saver is interrupted.
      const save = (sessionId: SessionId, changes: Changes) =>
        saving.withPermit(
          sql.withTransaction(write(sessionId, changes)).pipe(
            Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die),
            Effect.tap((change) => PubSub.publish(published, { sessionId, change })),
            Effect.uninterruptible,
          ),
        );

      const whole = (sessionId: SessionId) =>
        saving.withPermit(
          Effect.gen(function* () {
            const found = yield* projects.session(sessionId);
            if (Option.isNone(found)) {
              return yield* new SessionNotFound({ sessionId });
            }
            return new WholeSession({
              session: found.value.session,
              items: (yield* itemsOf({ sessionId, ids: null })).map(toItem),
              turns: (yield* turnsOf({ sessionId, ids: null })).map(toTurn),
            });
          }).pipe(Effect.catchTag(["SqlError", "SchemaError"], Effect.die)),
        );

      // Subscribed before the whole Session is read, so that no change falls between the two;
      // a change the whole Session already holds is passed over.
      const open = (sessionId: SessionId): Stream.Stream<SessionUpdate, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(published);
            const first = yield* whole(sessionId);
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter(
                (entry) =>
                  entry.sessionId === sessionId && entry.change.number > first.session.newestChange,
              ),
              Stream.map((entry) => entry.change),
            );
            return Stream.concat(Stream.succeed<SessionUpdate>(first), later);
          }),
        );

      return SessionRecords.of({ save, open });
    }),
  );
}

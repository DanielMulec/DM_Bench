/**
 * The Session Records as the Core keeps them in its database: the Session Items, the Turns
 * and the Harness Conversations of each Session. Every save is one change of its Session,
 * numbered one more than the change before it, and Clients are told after the save. A save
 * also keeps the Session's row in the list of Projects and Sessions: a user's message and the
 * end of a Turn move its last activity, its first message gives it its title, and its state
 * follows its running Turn and its open Harness Requests. A Session that is deleted is
 * removed whole in one save, which leaves a marker of it; its subscriptions end with "not
 * found", and a later save for it saves nothing.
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
import type { SubagentOfItem } from "./harness-contract.ts";
import { Projects, risingLastActivity } from "./projects.ts";
import { firstTitle } from "./titles.ts";
import {
  HarnessRequest,
  ItemClosing,
  ItemContent,
  ItemSubagent,
  SessionChange,
  SessionItem,
  SessionId,
  SessionItemId,
  SessionNotFound,
  StopReason,
  Turn,
  TurnConversation,
  TurnEnd,
  TurnEndReason,
  TurnId,
  TurnUsage,
  UserMessage,
  WholeSession,
} from "./shapes.ts";
import type { SessionUpdate } from "./shapes.ts";

/** A Session Item as it is to be saved; its place in the order is given at its first save. */
export interface ItemWrite {
  readonly id: SessionItemId;
  readonly rawId: string | null;
  readonly turnId: TurnId | null;
  readonly closing: ItemClosing | null;
  /** The subagent that made it, or null when the main agent or the user did. */
  readonly subagent: SubagentOfItem | null;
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
    readonly stopReason: StopReason | null;
  } | null;
  readonly usage: TurnUsage | null;
}

/** A Harness Conversation of a Session, by DM Bench's own id for it. */
export interface ConversationWrite {
  readonly id: string;
  readonly harness: string;
  /** The Harness's own id of the conversation, once the Harness has named it. */
  readonly conversationId: string | null;
  /** The position to resume it at, as the Harness last reported it. */
  readonly resumeAt: string | null;
}

/** A Session's Harness Conversation with the name DM Bench last wrote into it. */
export interface ConversationName {
  /** DM Bench's own id of the conversation. */
  readonly id: string;
  /** The Harness's own id of the conversation, once the Harness has reported it. */
  readonly conversationId: string | null;
  /** The name last written into it, or it was started with; null while there is none. */
  readonly nameWritten: string | null;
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
  subagent_id: Schema.NullOr(SessionItemId),
  subagent_parent_id: Schema.NullOr(SessionItemId),
  content: Schema.fromJsonString(ItemContent),
});

const TurnRow = Schema.Struct({
  id: TurnId,
  started_at: Schema.Int,
  ended_at: Schema.NullOr(Schema.Int),
  end_reason: Schema.NullOr(TurnEndReason),
  end_message: Schema.NullOr(Schema.String),
  stop_reason: Schema.NullOr(Schema.fromJsonString(StopReason)),
  usage: Schema.NullOr(Schema.fromJsonString(TurnUsage)),
  conversation: Schema.String,
  harness: Schema.String,
  conversation_id: Schema.NullOr(Schema.String),
});

const ConversationRow = Schema.Struct({
  id: Schema.String,
  harness: Schema.String,
  conversation_id: Schema.NullOr(Schema.String),
  resume_at: Schema.NullOr(Schema.String),
  name_written: Schema.NullOr(Schema.String),
});

const toItem = (row: typeof ItemRow.Type) =>
  new SessionItem({
    id: row.id,
    rawId: row.raw_id,
    turnId: row.turn_id,
    closing: row.closing,
    position: row.position,
    subagent:
      row.subagent_id === null
        ? null
        : new ItemSubagent({ id: row.subagent_id, parent: row.subagent_parent_id }),
    content: row.content,
  });

const toTurn = (row: typeof TurnRow.Type) =>
  new Turn({
    id: row.id,
    conversation: new TurnConversation({
      id: row.conversation,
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
            stopReason: row.stop_reason,
          }),
    usage: row.usage,
  });

const encodeContent = Schema.encodeSync(Schema.fromJsonString(ItemContent));
const encodeUsage = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(TurnUsage)));
const encodeStopReason = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(StopReason)));

// The kind of a Session Item, as it is saved: a kind this DM Bench does not know keeps its own.
const kindOf = (content: ItemContent): string =>
  content._tag === "OtherKind" ? content.kind : content._tag;

/** What a save did: the title the Session's first message gave it with it. */
export interface Saved {
  /**
   * The title the save gave the Session from the first message it saved, or null when it gave
   * none, as when it held no first message or the Session already had a title.
   */
  readonly firstTitle: string | null;
}

interface Written extends Saved {
  readonly change: SessionChange;
}

/** A saved change of a Session, or that the Session was deleted. */
type Published =
  | { readonly _tag: "Changed"; readonly sessionId: SessionId; readonly change: SessionChange }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

export class SessionRecords extends Context.Service<
  SessionRecords,
  {
    /**
     * Saves the changes as the Session's next change and tells the Clients after the save. A
     * Session that is gone, as one deleted meanwhile, takes nothing: the save saves nothing
     * and tells no one.
     */
    readonly save: (sessionId: SessionId, changes: Changes) => Effect.Effect<Saved, ItemIdTaken>;
    /**
     * The whole Session as saved, then every later saved change in order, until the Session
     * is deleted, which ends it with "not found".
     */
    readonly open: (sessionId: SessionId) => Stream.Stream<SessionUpdate, SessionNotFound>;
    /**
     * Removes the Session in one save, with its Session Items, its Turns, its Harness
     * Conversations and its picks, and leaves a marker with its id and when it was deleted;
     * the other Sessions stay as they are. The list is told that it is gone, and its
     * subscriptions end with "not found". A Session that is not there is left alone.
     */
    readonly remove: (sessionId: SessionId) => Effect.Effect<void>;
    /** The Session's newest Harness Conversation on that Harness, if it has one. */
    readonly conversationOf: (
      sessionId: SessionId,
      harness: string,
    ) => Effect.Effect<Option.Option<ConversationWrite>>;
    /**
     * The Session's newest Harness Conversation on that Harness, with the name last written
     * into it, if it has one.
     */
    readonly conversationNameOf: (
      sessionId: SessionId,
      harness: string,
    ) => Effect.Effect<Option.Option<ConversationName>>;
    /**
     * Keeps the name written into the Harness Conversation with DM Bench's id `conversation`,
     * or that a Turn started it with, null for none. It is no change of the Session Record,
     * and no Client is told.
     */
    readonly keepNameWritten: (conversation: string, name: string | null) => Effect.Effect<void>;
    /** Whether a Turn of the Session has not ended. */
    readonly hasOpenTurn: (sessionId: SessionId) => Effect.Effect<boolean>;
    /** Whether a Harness Request of the Session is open. */
    readonly hasOpenRequest: (sessionId: SessionId) => Effect.Effect<boolean>;
    /** The Session Item with that id, as saved, if the Session holds one. */
    readonly item: (
      sessionId: SessionId,
      id: SessionItemId,
    ) => Effect.Effect<Option.Option<SessionItem>>;
    /**
     * Closes what a run of the Host left open, as one change of each Session it touches: each
     * open Session Item as cancelled, each open Turn as ended because DM Bench stopped.
     */
    readonly closeLeftOpen: Effect.Effect<void>;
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
          sql`SELECT id, raw_id, turn_id, closing, position, subagent_id, subagent_parent_id,
                content FROM session_items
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
          sql`SELECT t.id, t.started_at, t.ended_at, t.end_reason, t.end_message, t.stop_reason,
                t.usage,
                c.id AS conversation, c.harness, c.conversation_id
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
              (session_id, id, raw_id, kind, turn_id, closing, position, subagent_id,
                subagent_parent_id, content)
            VALUES (${sessionId}, ${item.id}, ${item.rawId}, ${kindOf(item.content)}, ${item.turnId},
              ${item.closing},
              (SELECT COALESCE(MAX(position), -1) + 1 FROM session_items WHERE session_id = ${sessionId}),
              ${item.subagent?.id ?? null}, ${item.subagent?.parent ?? null},
              ${encodeContent(item.content)})
            ON CONFLICT (session_id, id) DO UPDATE SET
              raw_id = excluded.raw_id, closing = excluded.closing, content = excluded.content`;

      const writeTurn = (sessionId: SessionId, turn: TurnWrite) =>
        sql`INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at,
              end_reason, end_message, stop_reason, usage)
            VALUES (${turn.id}, ${sessionId}, ${turn.conversation}, ${turn.startedAt},
              ${turn.end?.at ?? null}, ${turn.end?.reason ?? null}, ${turn.end?.message ?? null},
              ${encodeStopReason(turn.end?.stopReason ?? null)}, ${encodeUsage(turn.usage)})
            ON CONFLICT (id) DO UPDATE SET
              harness_conversation_id = excluded.harness_conversation_id,
              ended_at = excluded.ended_at, end_reason = excluded.end_reason,
              end_message = excluded.end_message, stop_reason = excluded.stop_reason,
              usage = excluded.usage`;

      // Of the Turns to be saved, whether one ends that had not ended before.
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

      // Whether the Session holds a message of the user's.
      const hasMessage = Effect.fnUntraced(function* (sessionId: SessionId) {
        const found = yield* sql<{ readonly id: string }>`
          SELECT id FROM session_items WHERE session_id = ${sessionId}
            AND kind = ${UserMessage.identifier} LIMIT 1`;
        return found.length > 0;
      });

      // What a save changes of the Session's row: a user's message and a Turn's end move its
      // last activity, and the Session's first message gives it its title, unless it has one.
      // Streamed text changes neither. Read before the save's items are written.
      const rowChangeOf = Effect.fnUntraced(function* (
        sessionId: SessionId,
        newItems: ReadonlyArray<ItemWrite>,
        turnEnds: boolean,
      ) {
        const messages = newItems.flatMap((item) =>
          item.content._tag === "UserMessage" ? [item.content.text] : [],
        );
        const first = messages[0];
        return {
          activityAt: messages.length > 0 || turnEnds ? yield* Clock.currentTimeMillis : null,
          title: first === undefined || (yield* hasMessage(sessionId)) ? null : firstTitle(first),
        };
      });

      // Writes the row's change; the title it gave the Session, or null when it gave none, as
      // to a Session that already has one.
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
          UPDATE sessions SET title = ${change.title}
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
          sql`SELECT id, harness, conversation_id, resume_at, name_written
              FROM harness_conversations
              WHERE session_id = ${sessionId} AND harness = ${harness}
              ORDER BY rowid DESC LIMIT 1`,
      });

      const conversationOf = (sessionId: SessionId, harness: string) =>
        newestConversation({ sessionId, harness }).pipe(
          Effect.map(
            Option.map((row): ConversationWrite => ({
              id: row.id,
              harness: row.harness,
              conversationId: row.conversation_id,
              resumeAt: row.resume_at,
            })),
          ),
          Effect.orDie,
        );

      const conversationNameOf = (sessionId: SessionId, harness: string) =>
        newestConversation({ sessionId, harness }).pipe(
          Effect.map(
            Option.map((row): ConversationName => ({
              id: row.id,
              conversationId: row.conversation_id,
              nameWritten: row.name_written,
            })),
          ),
          Effect.orDie,
        );

      const keepNameWritten = (conversation: string, name: string | null) =>
        sql`UPDATE harness_conversations SET name_written = ${name} WHERE id = ${conversation}`.pipe(
          Effect.asVoid,
          Effect.orDie,
        );

      const openTurn = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: Schema.Struct({ id: Schema.String }),
        execute: (sessionId) =>
          sql`SELECT id FROM turns WHERE session_id = ${sessionId} AND end_reason IS NULL LIMIT 1`,
      });

      const hasOpenTurn = (sessionId: SessionId) =>
        openTurn(sessionId).pipe(Effect.map(Option.isSome), Effect.orDie);

      const openRequest = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: Schema.Struct({ id: Schema.String }),
        execute: (sessionId) =>
          sql`SELECT id FROM session_items WHERE session_id = ${sessionId}
                AND kind = ${HarnessRequest.identifier} AND closing IS NULL LIMIT 1`,
      });

      const hasOpenRequest = (sessionId: SessionId) =>
        openRequest(sessionId).pipe(Effect.map(Option.isSome), Effect.orDie);

      const item = (sessionId: SessionId, id: SessionItemId) =>
        itemsOf({ sessionId, ids: [id] }).pipe(
          Effect.map((rows) => Option.map(Option.fromUndefinedOr(rows[0]), toItem)),
          Effect.orDie,
        );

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

      const sessionHere = Effect.fnUntraced(function* (sessionId: SessionId) {
        const found = yield* sql<{ readonly id: string }>`
          SELECT id FROM sessions WHERE id = ${sessionId}`;
        return found.length > 0;
      });

      // The change the save wrote, with the title it gave, or none for a Session that is gone.
      const write = Effect.fnUntraced(function* (sessionId: SessionId, changes: Changes) {
        if (!(yield* sessionHere(sessionId))) {
          return Option.none<Written>();
        }
        const newItems = changes.newItems ?? [];
        yield* refuseTaken(sessionId, newItems);
        const items = [...newItems, ...(changes.items ?? [])];
        const turns = changes.turns ?? [];
        const rowChange = yield* rowChangeOf(
          sessionId,
          newItems,
          yield* endsATurn(sessionId, turns),
        );
        yield* Effect.forEach(changes.conversations ?? [], (conversation) =>
          writeConversation(sessionId, conversation),
        );
        yield* Effect.forEach(turns, (turn) => writeTurn(sessionId, turn));
        yield* Effect.forEach(items, (item) => writeItem(sessionId, item));
        const titled = yield* writeRow(sessionId, rowChange);
        const change = new SessionChange({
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
        return Option.some<Written>({ change, firstTitle: titled });
      });

      // A change that is saved is also told, also when the saver is interrupted: to the
      // Session's subscriptions, and to the list when it changed the Session's row.
      const save = (sessionId: SessionId, changes: Changes) =>
        saving.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(write(sessionId, changes)).pipe(
              Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die),
              Effect.flatMap(
                Option.match({
                  onNone: (): Effect.Effect<Saved> => Effect.succeed({ firstTitle: null }),
                  onSome: ({ change, firstTitle }) =>
                    Effect.as(PubSub.publish(published, { _tag: "Changed", sessionId, change }), {
                      firstTitle,
                    }),
                }),
              ),
            ),
          ),
        );

      // The rows that hang on the Session first, so that no reference outlives what it names;
      // the marker only when there was a Session to remove.
      const removeWhole = Effect.fnUntraced(function* (sessionId: SessionId) {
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

      // Under the permit of the saves and the list's lock, so that a save, an open and a
      // subscribe to the list each see the Session whole or not at all; told, also when the
      // remover is interrupted.
      const remove = (sessionId: SessionId) =>
        saving.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(removeWhole(sessionId)).pipe(
              Effect.orDie,
              Effect.flatMap((removed) =>
                removed ? PubSub.publish(published, { _tag: "Gone", sessionId }) : Effect.void,
              ),
              Effect.asVoid,
            ),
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
      // a change the whole Session already holds is passed over. The Session's removal ends it.
      const open = (sessionId: SessionId): Stream.Stream<SessionUpdate, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(published);
            const first = yield* whole(sessionId);
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter(
                (entry) =>
                  entry.sessionId === sessionId &&
                  (entry._tag === "Gone" || entry.change.number > first.session.newestChange),
              ),
              Stream.mapEffect((entry) =>
                entry._tag === "Gone"
                  ? Effect.fail(new SessionNotFound({ sessionId }))
                  : Effect.succeed(entry.change),
              ),
            );
            return Stream.concat(Stream.succeed<SessionUpdate>(first), later);
          }),
        );

      const sessionsLeftOpen = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({ session_id: Schema.String }),
        execute: () =>
          sql`SELECT session_id FROM turns WHERE end_reason IS NULL
              UNION SELECT session_id FROM session_items WHERE closing IS NULL`,
      });

      // One change of the Session: its open Session Items cancelled, its open Turns ended. A
      // Turn ends where its last activity was saved, the Session's last change, which a Turn
      // that runs makes, and not at this start, so that the time DM Bench was not running does
      // not count as the Turn's work; but after the user last saw the Session, which was while
      // the Turn still ran, so that the user is told of the cut. The Session's row takes that
      // end as its activity.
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
        yield* writeRow(sessionId, { activityAt: endedAt, title: null });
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

      // A database of a format from before the Session Records holds nothing to close.
      const recordsKept = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({ name: Schema.String }),
        execute: () =>
          sql`SELECT name FROM sqlite_schema
              WHERE type = 'table' AND name IN ('turns', 'session_items')`,
      });

      const closeLeftOpen = Effect.gen(function* () {
        if ((yield* recordsKept()).length < 2) {
          return;
        }
        for (const { session_id } of yield* sessionsLeftOpen()) {
          const sessionId = SessionId.make(session_id);
          yield* saving.withPermit(
            projects.savingSession(
              sessionId,
              sql
                .withTransaction(closeSession(sessionId))
                .pipe(
                  Effect.tap((change) =>
                    PubSub.publish(published, { _tag: "Changed", sessionId, change }),
                  ),
                ),
            ),
          );
        }
      }).pipe(Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die));

      return SessionRecords.of({
        save,
        open,
        conversationOf,
        conversationNameOf,
        keepNameWritten,
        hasOpenTurn,
        hasOpenRequest,
        item,
        closeLeftOpen,
        remove,
      });
    }),
  );
}

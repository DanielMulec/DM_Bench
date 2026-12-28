import { Clock, Context, Effect, Layer, Option, PubSub, Semaphore, Stream } from "effect";

import { Database } from "./database/database.ts";
import { Projects } from "./projects.ts";
import { firstTitle } from "./titles.ts";
import { SessionId, SessionNotFound, WholeSession } from "./shapes.ts";
import type {
  ChangedTurns,
  SessionChange,
  SessionItem,
  SessionItemId,
  SessionUpdate,
  Todo,
  Turn,
  SnapshotOutcome,
  TurnChanges,
  TurnId,
} from "./shapes.ts";
import { changedTurnsStatements, sameChangedTurns } from "./session-records/changed-turns.ts";
import { ItemIdTaken } from "./session-records/changes.ts";
import type { Changes, ConversationWrite, ItemWrite } from "./session-records/changes.ts";
import { leftOpenStatements } from "./session-records/left-open.ts";
import type { AwaitingSecondSnapshot } from "./session-records/left-open.ts";
import { toItem, toTurn } from "./session-records/rows.ts";
import { recordStatements } from "./session-records/statements.ts";

/** A Session's Harness Conversation with the name DM Bench last wrote into it. */
export interface ConversationName {
  /** DM Bench's own id of the conversation. */
  readonly id: string;
  /** The Harness's own id of the conversation, once the Harness has reported it. */
  readonly conversationId: string | null;
  /** The name last written into it, or it was started with; null while there is none. */
  readonly nameWritten: string | null;
}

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
/**
 * A saved change of a Session, with the Session's Turns that changed files as the change left
 * them when it changed a Turn, or that the Session was deleted.
 */
type Published =
  | {
      readonly _tag: "Changed";
      readonly sessionId: SessionId;
      readonly change: SessionChange;
      readonly changedTurns: ChangedTurns | null;
    }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

type Listed =
  | (Extract<Published, { readonly _tag: "Changed" }> & { readonly changedTurns: ChangedTurns })
  | Extract<Published, { readonly _tag: "Gone" }>;

/**
 * The Session Records as the Core keeps them in its database (ADRs 0004 and 0028): the Session
 * Items, the Turns and the Harness Conversations of each Session. Every save is one change of
 * its Session, numbered one more than the change before it, told to the Clients in the order
 * of the numbers.
 */
export class SessionRecords extends Context.Service<
  SessionRecords,
  {
    /**
     * Saves the changes as the Session's next change and tells the Clients after the save, also
     * when the saver is interrupted: the Session's subscriptions, and the list when the save
     * changed the Session's row. A user's message and the end of a Turn move the row's last
     * activity, and the Session's first message gives it its title, unless it has one;
     * streamed text changes neither. A Session that is gone, as one deleted meanwhile, takes
     * nothing: the save saves nothing and tells no one.
     */
    readonly save: (sessionId: SessionId, changes: Changes) => Effect.Effect<Saved, ItemIdTaken>;
    /**
     * The whole Session as saved, then every later saved change in order, until the Session
     * is deleted, which ends it with "not found". No change falls between the whole Session and
     * the later changes, and none of those is one the whole Session already holds.
     */
    readonly open: (sessionId: SessionId) => Stream.Stream<SessionUpdate, SessionNotFound>;
    /**
     * The Session's Turns that changed files as saved, then again, as they then stand, after
     * saved changes that change them, until the Session is deleted, which ends it with "not
     * found".
     */
    readonly openChangedTurns: (
      sessionId: SessionId,
    ) => Stream.Stream<ChangedTurns, SessionNotFound>;
    /**
     * Removes the Session in one save, with its Session Items, its Turns, its Harness
     * Conversations and its picks, and leaves a marker with its id and when it was deleted;
     * the other Sessions stay as they are. The list is told that it is gone, and its
     * subscriptions end with "not found", also when the remover is interrupted. A save, an open
     * and a subscription to the list each see the Session whole or not at all. A Session that
     * is not there is left alone.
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
    /**
     * The todos of the Session's newest todo list of the main agent in a Turn on the Harness
     * Conversation with DM Bench's id `conversation`, as saved, or none while it has none.
     */
    readonly todoListOf: (
      sessionId: SessionId,
      conversation: string,
    ) => Effect.Effect<ReadonlyArray<Todo>>;
    /** The Session Item with that id, as saved, if the Session holds one. */
    readonly item: (
      sessionId: SessionId,
      id: SessionItemId,
    ) => Effect.Effect<Option.Option<SessionItem>>;
    /** The Turn with that id, as saved, if the Session holds one. */
    readonly turn: (sessionId: SessionId, id: TurnId) => Effect.Effect<Option.Option<Turn>>;
    /**
     * Closes what a run of the Host left open, as one change of each Session it touches: each
     * open Session Item as cancelled, each open Turn as ended because DM Bench stopped. A Turn
     * ends at the latest of its start, its Session's last change and just after the user last
     * saw the Session, not at this start, so that the time DM Bench was not running does not
     * count as the Turn's work and the user is told of the cut. The Session's last activity
     * moves to the latest end, kept later than every Session's last activity so far.
     */
    readonly closeLeftOpen: Effect.Effect<void>;
    /**
     * Every Turn DM Bench's stop cut with a first Snapshot, or one tried, and no second, in the
     * order of their starts.
     */
    readonly awaitingSecondSnapshot: Effect.Effect<ReadonlyArray<AwaitingSecondSnapshot>>;
    /**
     * Saves the second Snapshot of a Turn that awaited it, and the list of its changes, as one
     * change of its Session, unless the Turn has its second by now or is gone; whether it saved.
     * It writes the second alone of the Turn's Snapshots.
     */
    readonly saveSecondSnapshot: (
      awaiting: AwaitingSecondSnapshot,
      after: SnapshotOutcome,
      changes: TurnChanges | null,
    ) => Effect.Effect<boolean>;
  }
>()("dm-bench/core/SessionRecords") {
  static readonly layer = Layer.effect(
    SessionRecords,
    Effect.gen(function* () {
      const sql = yield* Database;
      const projects = yield* Projects;
      const published = yield* PubSub.unbounded<Published>();
      const savesInOrder = yield* Semaphore.make(1);
      const statements = recordStatements(sql);
      const leftOpen = leftOpenStatements(sql, statements);
      const { changedTurnsOf } = changedTurnsStatements(sql, statements);

      const publishChange = (sessionId: SessionId, change: SessionChange) =>
        Effect.flatMap(
          change.turns.length === 0
            ? Effect.succeed(Option.none<ChangedTurns>())
            : changedTurnsOf(sessionId),
          (listed) =>
            PubSub.publish(published, {
              _tag: "Changed",
              sessionId,
              change,
              changedTurns: Option.getOrNull(listed),
            }),
        );

      const rowChangeBeforeWriting = Effect.fnUntraced(function* (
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
          title:
            first === undefined || (yield* statements.holdsUserMessage(sessionId))
              ? null
              : firstTitle(first),
        };
      });

      const conversationOf = (sessionId: SessionId, harness: string) =>
        statements.newestConversation({ sessionId, harness }).pipe(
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
        statements.newestConversation({ sessionId, harness }).pipe(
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

      const hasOpenTurn = (sessionId: SessionId) =>
        statements.openTurn(sessionId).pipe(Effect.map(Option.isSome), Effect.orDie);

      const hasOpenRequest = (sessionId: SessionId) =>
        statements.openRequest(sessionId).pipe(Effect.map(Option.isSome), Effect.orDie);

      const todoListOf = (sessionId: SessionId, conversation: string) =>
        statements
          .newestTodoList({ sessionId, conversation })
          .pipe(
            Effect.map(Option.match({ onNone: () => [], onSome: ({ content }) => content.todos })),
            Effect.orDie,
          );

      const item = (sessionId: SessionId, id: SessionItemId) =>
        statements.itemsOf({ sessionId, ids: [id] }).pipe(
          Effect.map((rows) => Option.map(Option.fromUndefinedOr(rows[0]), toItem)),
          Effect.orDie,
        );

      const turn = (sessionId: SessionId, id: TurnId) =>
        statements.turnsOf({ sessionId, ids: [id] }).pipe(
          Effect.map((rows) => Option.map(Option.fromUndefinedOr(rows[0]), toTurn)),
          Effect.orDie,
        );

      const refuseTaken = Effect.fnUntraced(function* (
        sessionId: SessionId,
        items: ReadonlyArray<ItemWrite>,
      ) {
        for (const item of items) {
          if (Option.isSome(yield* statements.itemExists({ sessionId, id: item.id }))) {
            return yield* new ItemIdTaken({ id: item.id });
          }
        }
      });

      const write = Effect.fnUntraced(function* (sessionId: SessionId, changes: Changes) {
        if (!(yield* statements.sessionHere(sessionId))) {
          return Option.none<Written>();
        }
        const newItems = changes.newItems ?? [];
        yield* refuseTaken(sessionId, newItems);
        const items = [...newItems, ...(changes.items ?? [])];
        const turns = changes.turns ?? [];
        const rowChange = yield* rowChangeBeforeWriting(
          sessionId,
          newItems,
          yield* statements.endsATurn(sessionId, turns),
        );
        yield* Effect.forEach(changes.conversations ?? [], (conversation) =>
          statements.writeConversation(sessionId, conversation),
        );
        yield* Effect.forEach(turns, (turn) => statements.writeTurn(sessionId, turn));
        yield* Effect.forEach(items, (item) => statements.writeItem(sessionId, item));
        const titled = yield* statements.writeRow(sessionId, rowChange);
        const change = yield* statements.nextChange(
          sessionId,
          items.map((item) => item.id),
          turns.map((turn) => turn.id),
        );
        return Option.some<Written>({ change, firstTitle: titled });
      });

      const save = (sessionId: SessionId, changes: Changes) =>
        savesInOrder.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(write(sessionId, changes)).pipe(
              Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die),
              Effect.flatMap(
                Option.match({
                  onNone: (): Effect.Effect<Saved> => Effect.succeed({ firstTitle: null }),
                  onSome: ({ change, firstTitle }) =>
                    Effect.as(publishChange(sessionId, change), { firstTitle }),
                }),
              ),
            ),
          ),
        );

      const remove = (sessionId: SessionId) =>
        savesInOrder.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(statements.removeWhole(sessionId)).pipe(
              Effect.orDie,
              Effect.flatMap((removed) =>
                removed ? PubSub.publish(published, { _tag: "Gone", sessionId }) : Effect.void,
              ),
              Effect.asVoid,
            ),
          ),
        );

      const whole = (sessionId: SessionId) =>
        savesInOrder.withPermit(
          Effect.gen(function* () {
            const found = yield* projects.session(sessionId);
            if (Option.isNone(found)) {
              return yield* new SessionNotFound({ sessionId });
            }
            return new WholeSession({
              session: found.value.session,
              items: (yield* statements.itemsOf({ sessionId, ids: null })).map(toItem),
              turns: (yield* statements.turnsOf({ sessionId, ids: null })).map(toTurn),
            });
          }).pipe(Effect.catchTag(["SqlError", "SchemaError"], Effect.die)),
        );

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

      const listedTurns = (sessionId: SessionId) =>
        savesInOrder.withPermit(
          Effect.gen(function* () {
            const found = yield* projects.session(sessionId);
            const listed = yield* changedTurnsOf(sessionId);
            if (Option.isNone(found) || Option.isNone(listed)) {
              return yield* new SessionNotFound({ sessionId });
            }
            return { listed: listed.value, newestChange: found.value.session.newestChange };
          }),
        );

      const openChangedTurns = (
        sessionId: SessionId,
      ): Stream.Stream<ChangedTurns, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(published);
            const first = yield* listedTurns(sessionId);
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter(
                (entry): entry is Listed =>
                  entry.sessionId === sessionId &&
                  (entry._tag === "Gone" ||
                    (entry.changedTurns !== null && entry.change.number > first.newestChange)),
              ),
              Stream.mapEffect((entry) =>
                entry._tag === "Gone"
                  ? Effect.fail(new SessionNotFound({ sessionId }))
                  : Effect.succeed(entry.changedTurns),
              ),
            );
            return Stream.concat(Stream.succeed(first.listed), later).pipe(
              Stream.changesWith(sameChangedTurns),
            );
          }),
        );

      const closeLeftOpen = Effect.gen(function* () {
        if ((yield* leftOpen.sessionRecordTables()).length < 2) {
          return;
        }
        for (const { session_id } of yield* leftOpen.sessionsLeftOpen()) {
          const sessionId = SessionId.make(session_id);
          yield* savesInOrder.withPermit(
            projects.savingSession(
              sessionId,
              sql
                .withTransaction(leftOpen.closeSession(sessionId))
                .pipe(Effect.tap((change) => publishChange(sessionId, change))),
            ),
          );
        }
      }).pipe(Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die));

      const awaitingSecondSnapshot = leftOpen.awaitingSecond.pipe(
        Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
      );

      const saveSecondSnapshot = (
        { sessionId, turnId }: AwaitingSecondSnapshot,
        after: SnapshotOutcome,
        changes: TurnChanges | null,
      ) =>
        savesInOrder.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(leftOpen.writeSecond(sessionId, turnId, after, changes)).pipe(
              Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die),
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.succeed(false),
                  onSome: (change) => Effect.as(publishChange(sessionId, change), true),
                }),
              ),
            ),
          ),
        );

      return SessionRecords.of({
        save,
        open,
        openChangedTurns,
        conversationOf,
        conversationNameOf,
        keepNameWritten,
        hasOpenTurn,
        hasOpenRequest,
        todoListOf,
        item,
        turn,
        closeLeftOpen,
        awaitingSecondSnapshot,
        saveSecondSnapshot,
        remove,
      });
    }),
  );
}

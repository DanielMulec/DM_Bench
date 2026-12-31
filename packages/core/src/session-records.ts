import { Context, Effect, Layer, Option, PubSub, Semaphore, Stream } from "effect";
import type { Scope } from "effect";

import { Database } from "./database/database.ts";
import { OwedWork } from "./owed-work.ts";
import { Projects } from "./projects.ts";
import { SessionNotFound, TurnId, WholeSession } from "./shapes.ts";
import type {
  ChangedTurns,
  QueuedMessageId,
  SessionChange,
  SessionId,
  SessionItemId,
  SessionItem,
  SessionUpdate,
  Todo,
  Turn,
  SnapshotOutcome,
  TurnChanges,
} from "./shapes.ts";
import { changedTurnsStatements, sameChangedTurns } from "./session-records/changed-turns.ts";
import type {
  Changes,
  ConversationWrite,
  ItemIdTaken,
  Saved,
  SavedBeside,
} from "./session-records/changes.ts";
import { conversationNames } from "./session-records/conversation-names.ts";
import type { ConversationName } from "./session-records/conversation-names.ts";
import { cutTurnStatements } from "./session-records/cut-turns.ts";
import { handOverStatements } from "./session-records/hand-overs.ts";
import { hostRunStatements } from "./session-records/host-runs.ts";
import { leftOpenStatements } from "./session-records/left-open.ts";
import { toItem, toTurn } from "./session-records/rows.ts";
import { queueStatements } from "./session-records/queue.ts";
import type { NextOfQueue, WaitingMessage } from "./session-records/queue.ts";
import { sortingOut } from "./session-records/sorting-out.ts";
import type { OwedAtTheStart } from "./session-records/sorting-out.ts";
import { inOneStepOf, recordStatements } from "./session-records/statements.ts";
import { writingOf } from "./session-records/writing.ts";

/** A saved change with the Session it is of. */
export interface SavedChange {
  readonly sessionId: SessionId;
  readonly change: SessionChange;
}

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
 * The Session Records in the Core's database (ADRs 0004 and 0028). Every save is one change of its
 * Session, numbered one more than the change before it, told to the Clients in the order of the
 * numbers.
 */
export class SessionRecords extends Context.Service<
  SessionRecords,
  {
    /**
     * Saves the changes as the Session's next change and tells its subscriptions, and the list when
     * its row changed, also when the saver is interrupted. A user's message, queued or not, and a
     * Turn's end move the row's last activity. A Session gone takes nothing.
     */
    readonly save: <E = never>(
      sessionId: SessionId,
      changes: Changes,
      beside?: SavedBeside<E>,
    ) => Effect.Effect<Saved, ItemIdTaken | E>;
    /** Every change saved from now on, of whichever Session, in the order they are told. */
    readonly saved: Effect.Effect<Stream.Stream<SavedChange>, never, Scope.Scope>;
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
     * Removes the Session with all it holds in one save, which runs `keep` last, and leaves a marker
     * of its id and deletion time; the list is told, and its subscriptions end with "not found". A
     * save, an open and a subscription to the list see it whole or not at all.
     */
    readonly remove: (sessionId: SessionId, keep: Effect.Effect<void>) => Effect.Effect<void>;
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
    /**
     * As `keepNameWritten`, that no try could write the Session's title of that `titleRevision`,
     * whichever Harness Conversation the Session goes on in; a title set since is not given up.
     */
    readonly keepTitleGivenUp: (sessionId: SessionId, titleRevision: number) => Effect.Effect<void>;
    /**
     * Saves the first mark of a message, before it is handed to the Harness Adapter (ADR 0025). Like
     * the second, it is no change of the Session Record, and no Client is told.
     */
    readonly markHanding: (sessionId: SessionId, message: SessionItemId) => Effect.Effect<void>;
    /**
     * Takes the first mark back from a message that the Harness never read, inside the save of what
     * that changes, so that no crash leaves the one without the other.
     */
    readonly markNeverRead: (sessionId: SessionId, message: SessionItemId) => Effect.Effect<void>;
    /** The Turn of the Session that has not ended, if one has not. */
    readonly openTurnOf: (sessionId: SessionId) => Effect.Effect<Option.Option<TurnId>>;
    /** The Queued Message the Host takes next: of a held queue, only one that skips the hold. */
    readonly nextQueued: (
      sessionId: SessionId,
      which?: NextOfQueue,
    ) => Effect.Effect<Option.Option<WaitingMessage>>;
    /** The Queued Message with that id, held or not, if it still waits. */
    readonly queuedMessage: (
      sessionId: SessionId,
      id: QueuedMessageId,
    ) => Effect.Effect<Option.Option<WaitingMessage>>;
    /** Whether a Session Item was made of the Queued Message with that id, which ended its waiting. */
    readonly queuedWasSent: (sessionId: SessionId, id: QueuedMessageId) => Effect.Effect<boolean>;
    /** The number of the Session's newest saved change, 0 while it has none or is gone. */
    readonly newestChangeOf: (sessionId: SessionId) => Effect.Effect<number>;
    /** Runs a check and what it lets be saved in one transaction, which a failure undoes whole. */
    readonly inOneStep: <A, E>(step: Effect.Effect<A, E>) => Effect.Effect<A, E>;
    /** A Harness Request of the Session that waits for its answer, if one does besides those named. */
    readonly openRequestOf: (
      sessionId: SessionId,
      besides?: ReadonlyArray<SessionItemId>,
    ) => Effect.Effect<Option.Option<SessionItemId>>;
    /** The Session's open questions whose Turn has ended, in their order. */
    readonly openQuestionsOfEndedTurns: (
      sessionId: SessionId,
    ) => Effect.Effect<ReadonlyArray<SessionItem>>;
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
     * Sorts out what the last run left, Session by Session, as `sortingOut` says. From then on this run counts
     * as one that crashed, until what stands on these records has ended as the Host stops.
     */
    readonly closeLeftOpen: (owes: OwedAtTheStart) => Effect.Effect<void>;
    /**
     * Whether DM Bench's own message is still to have the Harness go on with the cut Turn: nothing newer
     * came in the Session, and no such message for it was handed over.
     */
    readonly stillToContinue: (sessionId: SessionId, cut: TurnId) => Effect.Effect<boolean>;
    /**
     * Saves the second Snapshot of a Turn that awaited it, and the list of its changes, as one
     * change of its Session, unless the Turn has its second by now or is gone; whether it saved.
     * It writes the second alone of the Turn's Snapshots.
     */
    readonly saveSecondSnapshot: (
      sessionId: SessionId,
      turnId: TurnId,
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
      const owedWork = yield* OwedWork;
      const published = yield* PubSub.unbounded<Published>();
      const savesInOrder = yield* Semaphore.make(1);
      const statements = recordStatements(sql);
      const handOvers = handOverStatements(sql);
      const queue = queueStatements(sql);
      const cutTurns = cutTurnStatements(sql, statements);
      const write = writingOf(sql, statements, queue, cutTurns);
      const inOneStep = inOneStepOf(sql);
      const names = conversationNames(sql, statements);
      const leftOpen = leftOpenStatements(sql, statements, queue);
      const { changedTurnsOf } = changedTurnsStatements(sql, statements);
      const hostRuns = hostRunStatements(sql);
      const sortOut = sortingOut(leftOpen, cutTurns, owedWork);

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

      const openTurnOf = (sessionId: SessionId) =>
        statements
          .openTurn(sessionId)
          .pipe(Effect.map(Option.map(({ id }) => TurnId.make(id))), Effect.orDie);

      const newestChangeOf = (sessionId: SessionId) =>
        statements.newestChange(sessionId).pipe(
          Effect.map(({ newest_change }) => newest_change),
          Effect.catchTag("NoSuchElementError", () => Effect.succeed(0)),
          Effect.orDie,
        );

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

      const save = <E = never>(
        sessionId: SessionId,
        changes: Changes,
        { admits = Effect.succeed(true), keep = () => Effect.void }: Partial<SavedBeside<E>> = {},
      ) =>
        savesInOrder.withPermit(
          projects.savingSession(
            sessionId,
            inOneStep(
              Effect.gen(function* () {
                const admitted = yield* admits;
                const written = admitted
                  ? yield* Effect.catchTag(
                      write(sessionId, changes),
                      ["SqlError", "SchemaError", "NoSuchElementError"],
                      Effect.die,
                    )
                  : Option.none();
                const saved: Saved = {
                  admitted,
                  firstTitle: Option.getOrNull(written)?.firstTitle ?? null,
                };
                yield* keep(saved);
                return { saved, written };
              }),
            ).pipe(
              Effect.flatMap(({ saved, written }) =>
                Option.match(written, {
                  onNone: () => Effect.succeed(saved),
                  onSome: ({ change }) => Effect.as(publishChange(sessionId, change), saved),
                }),
              ),
            ),
          ),
        );

      const remove = (sessionId: SessionId, keep: Effect.Effect<void>) =>
        savesInOrder.withPermit(
          projects.savingSession(
            sessionId,
            sql.withTransaction(Effect.tap(statements.removeWhole(sessionId), () => keep)).pipe(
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
              queue: yield* queue.queueOf(sessionId),
            });
          }).pipe(Effect.catchTag(["SqlError", "SchemaError"], Effect.die)),
        );

      const saved = Effect.map(PubSub.subscribe(published), (subscription) =>
        Stream.fromSubscription(subscription).pipe(
          Stream.filter((entry) => entry._tag === "Changed"),
        ),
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

      let isSortedOut = false;
      yield* Effect.addFinalizer(() =>
        isSortedOut ? Effect.orDie(hostRuns.noteCleanStop) : Effect.void,
      );

      const closeLeftOpen: SessionRecords["Service"]["closeLeftOpen"] = Effect.fnUntraced(
        function* (owes) {
          if (!(yield* leftOpen.keepsWhatItReads)) {
            return;
          }
          const afterACrash = !(yield* hostRuns.lastStoppedCleanly);
          const sessions = new Set([
            ...(yield* leftOpen.sessionsLeftOpen()).map((left) => left.session_id),
            ...(yield* owedWork.sessionsWithLost),
            ...(yield* owes.sessionsToGoOn),
          ]);
          for (const sessionId of sessions) {
            yield* savesInOrder.withPermit(
              projects.savingSession(
                sessionId,
                Effect.tap(
                  sql.withTransaction(sortOut(sessionId, owes, afterACrash)),
                  Option.match({
                    onNone: () => Effect.void,
                    onSome: (change) => publishChange(sessionId, change),
                  }),
                ),
              ),
            );
          }
          yield* hostRuns.noteRunning;
          isSortedOut = true;
        },
        Effect.catchTag(["SqlError", "SchemaError", "NoSuchElementError"], Effect.die),
      );

      const saveSecondSnapshot = (
        sessionId: SessionId,
        turnId: TurnId,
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
        saved,
        nextQueued: (...asked) => Effect.orDie(queue.nextOf(...asked)),
        queuedMessage: (...asked) => Effect.orDie(queue.messageOf(...asked)),
        queuedWasSent: (...asked) => Effect.orDie(queue.wasSent(...asked)),
        open,
        openChangedTurns,
        conversationOf,
        conversationNameOf: names.of,
        keepNameWritten: names.keepWritten,
        keepTitleGivenUp: names.keepGivenUp,
        markHanding: handOvers.handing,
        markNeverRead: handOvers.neverRead,
        openTurnOf,
        newestChangeOf,
        openRequestOf: (...asked) => Effect.orDie(statements.openRequestOf(...asked)),
        openQuestionsOfEndedTurns: (sessionId) =>
          Effect.orDie(statements.openQuestionsOfEndedTurns(sessionId)),
        todoListOf,
        item,
        inOneStep,
        turn,
        closeLeftOpen,
        stillToContinue: cutTurns.stillToContinue,
        saveSecondSnapshot,
        remove,
      });
    }),
  );
}

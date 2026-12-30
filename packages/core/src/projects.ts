import { Clock, Context, Effect, Layer, Option, PubSub, Schema, Semaphore, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

import { Database } from "./database/database.ts";
import { Receipts, requestKind } from "./receipts.ts";
import {
  FolderRefused,
  Project,
  ProjectAdded,
  ProjectChanged,
  ProjectId,
  ProjectNotFound,
  ProjectWithSessions,
  RenameRefused,
  SessionNotFound,
  SessionRow,
  SessionRowChanged,
  SessionStarted,
  WholeList,
} from "./shapes.ts";
import type {
  ClientRequestId,
  ListChange,
  ListUpdate,
  RequestIdUsed,
  Session,
  SessionId,
  TurnId,
} from "./shapes.ts";
import type { KeepReceipt } from "./receipts.ts";
import { risingLastActivity, rowChangeOf, toProject, toRow, toSession } from "./projects/rows.ts";
import { listStatements } from "./projects/statements.ts";
import { fittedTitle } from "./titles.ts";

const projectForFolder = requestKind("ProjectForFolder", Project, FolderRefused);
const projectTrustChange = requestKind("ChangeProjectTrust", Schema.Void, ProjectNotFound);
const sessionStart = requestKind("StartSession", SessionRow, ProjectNotFound);
const sessionSeen = requestKind("TellSessionSeen", Schema.Void, SessionNotFound);

/**
 * The Projects and their Sessions in the Core's database, and their list that Clients subscribe
 * to: a subscriber misses no change and gets none twice. When the user last saw a Session is kept
 * here too, by the Host's clock, and only ever moves forward.
 */
export class Projects extends Context.Service<
  Projects,
  {
    /** The complete list of Projects and Sessions, then every later change in the order saved. */
    readonly openList: Stream.Stream<ListUpdate>;
    readonly forFolder: (
      requestId: ClientRequestId,
      folder: string,
    ) => Effect.Effect<Project, FolderRefused | RequestIdUsed>;
    /**
     * Switches Project Trust for the Project, and tells the list the Project when that changed
     * it; the value it already has changes nothing.
     */
    readonly changeProjectTrust: (
      requestId: ClientRequestId,
      projectId: ProjectId,
      on: boolean,
    ) => Effect.Effect<void, ProjectNotFound | RequestIdUsed>;
    /**
     * Whether Project Trust is on for the Project of the folder: for all Projects and for that
     * one; false for a folder that is no Project.
     */
    readonly projectTrustOn: (folder: string) => Effect.Effect<boolean, Error>;
    /**
     * Starts a Session in the Project. Its id is none a deleted Session had, and its dates keep
     * rising. The same request again is answered with the row as it started, also when the Session
     * has changed or is gone.
     */
    readonly startSession: (
      requestId: ClientRequestId,
      projectId: ProjectId,
    ) => Effect.Effect<SessionRow, ProjectNotFound | RequestIdUsed>;
    /**
     * A Session with the folder of its Project and its title, null while it has none, if there
     * is such a Session.
     */
    readonly session: (sessionId: SessionId) => Effect.Effect<
      Option.Option<{
        readonly session: Session;
        readonly folder: string;
        readonly title: string | null;
      }>
    >;
    /**
     * Runs a save of the Session to its end, in order with every other change of the list, and
     * tells the list the Session's row after the save when the save changed it, or that the
     * Session is gone when the save removed it.
     */
    readonly savingSession: <A, E>(
      sessionId: SessionId,
      save: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E>;
    /**
     * Gives the Session the title `to` when it still has the title `from` and the user has
     * not set one, and tells the list its row; whether it did. Only the title is written. A
     * Session whose title changed meanwhile, as by a rename, keeps it.
     */
    readonly replaceTitle: (
      sessionId: SessionId,
      from: string,
      to: string,
    ) => Effect.Effect<boolean>;
    /**
     * Gives the Session the title the user wrote, its whitespace collapsed and cut at 200
     * characters, marked as set by the user, with `keep` in one transaction; an empty title is
     * refused. A title call's answer after it is dropped, and one before it is replaced.
     */
    readonly rename: (
      sessionId: SessionId,
      written: string,
      keep?: Effect.Effect<void>,
    ) => Effect.Effect<void, RenameRefused>;
    /**
     * Keeps that the user sees the Session now, by the Host's clock, unless it was seen later or
     * a Turn other than `endedTurn` is its newest that ended; of two tellings the later one stands.
     * A telling naming the newest ended Turn has seen its end, also one set in the clock's future.
     */
    readonly seen: (
      requestId: ClientRequestId,
      sessionId: SessionId,
      endedTurn: TurnId | null,
    ) => Effect.Effect<void, SessionNotFound | RequestIdUsed>;
  }
>()("dm-bench/core/Projects") {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const sql = yield* Database;
      const receipts = yield* Receipts;
      const told = yield* PubSub.unbounded<ListChange>();
      const listLock = yield* Semaphore.make(1);

      const {
        allProjects,
        allRows,
        rowById,
        projectByFolder,
        projectById,
        projectTrustOn: trustRow,
        sessionWithFolder,
        idNoDeletedSessionHad,
      } = listStatements(sql);
      const saveAndTellList = <A, E>(
        save: Effect.Effect<A, E>,
        changesOf: (saved: A) => Effect.Effect<ReadonlyArray<ListChange>>,
      ): Effect.Effect<A, E> =>
        listLock.withPermit(
          Effect.uninterruptible(
            Effect.tap(save, (saved) =>
              Effect.flatMap(changesOf(saved), (changes) => PubSub.publishAll(told, changes)),
            ),
          ),
        );

      const wholeList = Effect.gen(function* () {
        const projects = yield* allProjects();
        const rows = yield* allRows();
        return new WholeList({
          projects: projects.map(
            (project) =>
              new ProjectWithSessions({
                project: toProject(project),
                sessions: rows.filter((row) => row.project_id === project.id).map(toRow),
              }),
          ),
        });
      }).pipe(Effect.orDie);

      const openList: Stream.Stream<ListUpdate> = Stream.unwrap(
        listLock.withPermit(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(told);
            const whole = yield* wholeList;
            return Stream.concat(
              Stream.succeed<ListUpdate>(whole),
              Stream.fromSubscription(subscription),
            );
          }),
        ),
      );

      const addProject = Effect.fnUntraced(function* (folder: string, keep: KeepReceipt<Project>) {
        if (!isAbsolute(folder)) {
          return yield* new FolderRefused({
            folder,
            message: "A Project's folder is named by its absolute path.",
          });
        }
        const normalised = resolve(folder);
        const id = ProjectId.make(randomUUID());
        const add = sql.withTransaction(
          Effect.gen(function* () {
            const added = yield* sql<{ readonly id: string }>`
              INSERT INTO projects (id, folder) VALUES (${id}, ${normalised})
              ON CONFLICT (folder) DO NOTHING RETURNING id`;
            const project = toProject(yield* projectByFolder(normalised));
            yield* keep(project, { projectId: project.id });
            return { project, added };
          }),
        );
        const { project } = yield* saveAndTellList(Effect.orDie(add), ({ added, project }) =>
          Effect.succeed(added.length > 0 ? [new ProjectAdded({ project })] : []),
        );
        return project;
      });

      const forFolder = Effect.fn("Projects.forFolder")(
        (requestId: ClientRequestId, folder: string) =>
          receipts.once(
            { id: requestId, kind: projectForFolder, of: { projectId: null }, content: { folder } },
            (keep) => addProject(folder, keep),
          ),
      );

      const switchProjectTrust = Effect.fnUntraced(function* (
        projectId: ProjectId,
        on: boolean,
        keep: KeepReceipt<void>,
      ) {
        const column = on ? 1 : 0;
        const change = Effect.gen(function* () {
          const before = yield* Effect.orDie(projectById(projectId));
          if (Option.isNone(before)) {
            return yield* new ProjectNotFound({ projectId });
          }
          yield* keep();
          if (before.value.project_trust === column) {
            return [];
          }
          yield* Effect.orDie(
            sql`UPDATE projects SET project_trust = ${column} WHERE id = ${projectId}`,
          );
          const project = toProject({ ...before.value, project_trust: column });
          return [new ProjectChanged({ project })];
        });
        yield* saveAndTellList(
          change.pipe(sql.withTransaction, Effect.catchTag("SqlError", Effect.die)),
          Effect.succeed,
        );
      });

      const changeProjectTrust = Effect.fn("Projects.changeProjectTrust")(
        (requestId: ClientRequestId, projectId: ProjectId, on: boolean) =>
          receipts.once(
            { id: requestId, kind: projectTrustChange, of: { projectId }, content: { on } },
            (keep) => switchProjectTrust(projectId, on, keep),
          ),
      );

      const projectTrustOn = (folder: string) =>
        Effect.map(
          trustRow(folder),
          Option.match({ onNone: () => false, onSome: ({ on }) => on === 1 }),
        );

      const startNewSession = Effect.fnUntraced(function* (
        projectId: ProjectId,
        keep: KeepReceipt<SessionRow>,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const start = Effect.gen(function* () {
          if (Option.isNone(yield* Effect.orDie(projectById(projectId)))) {
            return yield* new ProjectNotFound({ projectId });
          }
          const insert = sql.withTransaction(
            Effect.gen(function* () {
              const id = yield* idNoDeletedSessionHad;
              yield* sql`INSERT INTO sessions (id, project_id, changed_at, started_at, last_activity)
                  VALUES (${id}, ${projectId},
                    MAX(${now}, COALESCE((SELECT MAX(changed_at) FROM sessions), -1) + 1),
                    ${now}, ${risingLastActivity(sql, now)})`;
              const row = toRow(Option.getOrThrow(yield* rowById(id)));
              yield* keep(row);
              return row;
            }),
          );
          return yield* Effect.orDie(insert);
        });
        return yield* saveAndTellList(start, (row) =>
          Effect.succeed([new SessionStarted({ row })]),
        );
      });

      const startSession = Effect.fn("Projects.startSession")(
        (requestId: ClientRequestId, projectId: ProjectId) =>
          receipts.once(
            { id: requestId, kind: sessionStart, of: { projectId }, content: null },
            (keep) => startNewSession(projectId, keep),
          ),
      );

      const session = (sessionId: SessionId) =>
        sessionWithFolder(sessionId).pipe(
          Effect.map(
            Option.map((record) => ({
              session: toSession(record),
              folder: record.folder,
              title: record.title,
            })),
          ),
          Effect.orDie,
        );

      const savingSession = <A, E>(sessionId: SessionId, save: Effect.Effect<A, E>) =>
        saveAndTellList(
          Effect.gen(function* () {
            const before = yield* Effect.orDie(rowById(sessionId));
            return { before, saved: yield* save };
          }),
          ({ before }) =>
            rowById(sessionId).pipe(
              Effect.map((after) => rowChangeOf(sessionId, before, after)),
              Effect.orDie,
            ),
        ).pipe(Effect.map(({ saved }) => saved));

      const rowChangeIfWritten = (sessionId: SessionId, wrote: boolean) =>
        wrote
          ? rowById(sessionId).pipe(
              Effect.map(
                Option.match({
                  onNone: () => [],
                  onSome: (row) => [new SessionRowChanged({ row: toRow(row) })],
                }),
              ),
              Effect.orDie,
            )
          : Effect.succeed([]);

      const replaceTitle = (sessionId: SessionId, from: string, to: string) =>
        saveAndTellList(
          Effect.orDie(
            sql<{ readonly id: string }>`UPDATE sessions SET title = ${to}
              WHERE id = ${sessionId} AND title = ${from} AND title_set_by_user = 0
              RETURNING id`,
          ),
          (replaced) => rowChangeIfWritten(sessionId, replaced.length > 0),
        ).pipe(Effect.map((replaced) => replaced.length > 0));

      const rename = Effect.fn("Projects.rename")(function* (
        sessionId: SessionId,
        written: string,
        keep: Effect.Effect<void> = Effect.void,
      ) {
        const title = fittedTitle(written);
        if (title === null) {
          return yield* new RenameRefused({
            reason: "titleEmpty",
            message: "A Session's title cannot be empty.",
          });
        }
        const renamed = yield* saveAndTellList(
          Effect.orDie(
            sql<{ readonly id: string }>`UPDATE sessions
              SET title = ${title}, title_set_by_user = 1
              WHERE id = ${sessionId} RETURNING id`.pipe(
              Effect.tap((renamed) => (renamed.length > 0 ? keep : Effect.void)),
              sql.withTransaction,
            ),
          ),
          (renamed) => rowChangeIfWritten(sessionId, renamed.length > 0),
        );
        if (renamed.length === 0) {
          return yield* new RenameRefused({
            reason: "sessionNotFound",
            message: "The Host has no such Session.",
          });
        }
      });

      const noteSeen = (sessionId: SessionId, endedTurn: TurnId | null, keep: KeepReceipt<void>) =>
        savingSession(
          sessionId,
          Effect.gen(function* () {
            const row = yield* Effect.orDie(rowById(sessionId));
            if (Option.isNone(row)) {
              return yield* new SessionNotFound({ sessionId });
            }
            yield* keep();
            if (row.value.turn_ended_id !== endedTurn) {
              return;
            }
            const now = Math.max(yield* Clock.currentTimeMillis, row.value.turn_ended_at ?? 0);
            yield* Effect.orDie(
              sql`UPDATE sessions SET last_seen = MAX(COALESCE(last_seen, ${now}), ${now})
                  WHERE id = ${sessionId}`,
            );
          }).pipe(sql.withTransaction, Effect.catchTag("SqlError", Effect.die)),
        );

      const seen = Effect.fn("Projects.seen")(
        (requestId: ClientRequestId, sessionId: SessionId, endedTurn: TurnId | null) =>
          receipts.once(
            { id: requestId, kind: sessionSeen, of: { sessionId }, content: { endedTurn } },
            (keep) => noteSeen(sessionId, endedTurn, keep),
          ),
      );

      return Projects.of({
        openList,
        forFolder,
        changeProjectTrust,
        projectTrustOn,
        startSession,
        session,
        savingSession,
        replaceTitle,
        rename,
        seen,
      });
    }),
  );
}

/**
 * The Projects and their Sessions, as the Core keeps them in its database, and the list of
 * them that Clients subscribe to. Every save that changes the list runs under the list's one
 * lock and tells the list after it, so that a subscribe, which reads the whole list under the
 * same lock, misses no change and gets none twice. A row's state is read from the Session
 * Record with the row, so that the save that starts or ends a Turn, or opens or closes a
 * Harness Request, tells the list.
 */
import {
  Clock,
  Context,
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
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

import { Database } from "./database/database.ts";
import {
  FolderRefused,
  HarnessRequest,
  Project,
  ProjectAdded,
  ProjectId,
  ProjectNotFound,
  ProjectWithSessions,
  RenameRefused,
  Session,
  SessionId,
  SessionItemId,
  SessionRow,
  SessionRowChanged,
  SessionStarted,
  WholeList,
} from "./shapes.ts";
import type { ListChange, ListUpdate } from "./shapes.ts";
import { userTitle } from "./titles.ts";

const ProjectInDatabase = Schema.Struct({ id: ProjectId, folder: Schema.String });
const SessionInDatabase = Schema.Struct({
  id: SessionId,
  project_id: ProjectId,
  newest_change: Schema.Int,
  changed_at: Schema.Int,
});
const RowInDatabase = Schema.Struct({
  id: SessionId,
  project_id: ProjectId,
  title: Schema.NullOr(Schema.String),
  last_activity: Schema.Int,
  /** 1 while a Turn of the Session has not ended, else 0. */
  turn_running: Schema.Int,
  open_request: Schema.NullOr(SessionItemId),
});
type RowInDatabase = typeof RowInDatabase.Type;

const toSession = (record: typeof SessionInDatabase.Type) =>
  new Session({
    id: record.id,
    projectId: record.project_id,
    newestChange: record.newest_change,
    changedAt: DateTime.makeUnsafe(record.changed_at),
  });

const toRow = (record: RowInDatabase) =>
  new SessionRow({
    id: record.id,
    projectId: record.project_id,
    title: record.title,
    state:
      record.open_request !== null
        ? "waitingForUser"
        : record.turn_running === 1
          ? "working"
          : "idle",
    openRequest: record.open_request,
    lastActivity: DateTime.makeUnsafe(record.last_activity),
  });

const sameRow = (before: Option.Option<RowInDatabase>, after: RowInDatabase): boolean =>
  Option.isSome(before) &&
  before.value.title === after.title &&
  before.value.last_activity === after.last_activity &&
  before.value.turn_running === after.turn_running &&
  before.value.open_request === after.open_request;

// A row's columns, its state read from the Session Record: whether a Turn of it has not
// ended, and its oldest open Harness Request.
const rowColumns = `id, project_id, title, last_activity,
  EXISTS (SELECT 1 FROM turns t WHERE t.session_id = sessions.id AND t.end_reason IS NULL)
    AS turn_running,
  (SELECT i.id FROM session_items i WHERE i.session_id = sessions.id
    AND i.kind = '${HarnessRequest.identifier}' AND i.closing IS NULL
    ORDER BY i.position LIMIT 1) AS open_request`;

/**
 * A Session's last activity at `now`: the Host's clock, or one millisecond after the latest
 * last activity when that is not earlier, so that the dates keep rising.
 */
export const risingLastActivity = (sql: Database["Service"], now: number) =>
  sql`MAX(${now}, COALESCE((SELECT MAX(last_activity) FROM sessions), -1) + 1)`;

export class Projects extends Context.Service<
  Projects,
  {
    /** The complete list of Projects and Sessions, then every later change in the order saved. */
    readonly openList: Stream.Stream<ListUpdate>;
    readonly forFolder: (folder: string) => Effect.Effect<Project, FolderRefused>;
    readonly startSession: (projectId: ProjectId) => Effect.Effect<SessionRow, ProjectNotFound>;
    /** A Session with the folder of its Project, if there is such a Session. */
    readonly session: (
      sessionId: SessionId,
    ) => Effect.Effect<Option.Option<{ readonly session: Session; readonly folder: string }>>;
    /**
     * Runs a save of the Session under the list's lock, to its end, and tells the list the
     * Session's row after the save when the save changed it.
     */
    readonly savingSession: <A, E>(
      sessionId: SessionId,
      save: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E>;
    /**
     * Gives the Session the title `to` when it still has the title `from` and the user has
     * not set one, and tells the list its row; whether it did. A Session whose title changed
     * meanwhile keeps it.
     */
    readonly replaceTitle: (
      sessionId: SessionId,
      from: string,
      to: string,
    ) => Effect.Effect<boolean>;
    /**
     * Gives the Session the title the user wrote, with its whitespace collapsed and cut at
     * 200 characters, marked as set by the user, and tells the list its row. An empty title
     * and a Session the Host does not have are refused, and the title stays as it was.
     */
    readonly rename: (sessionId: SessionId, written: string) => Effect.Effect<void, RenameRefused>;
  }
>()("dm-bench/core/Projects") {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const sql = yield* Database;
      const told = yield* PubSub.unbounded<ListChange>();
      // One change of the list at a time, told in the order saved; the whole list is read
      // under it too.
      const listLock = yield* Semaphore.make(1);

      const allProjects = SqlSchema.findAll({
        Request: Schema.Void,
        Result: ProjectInDatabase,
        execute: () => sql`SELECT id, folder FROM projects ORDER BY rowid`,
      });
      const allRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: RowInDatabase,
        execute: () =>
          sql`SELECT ${sql.literal(rowColumns)} FROM sessions
              ORDER BY last_activity DESC, rowid DESC`,
      });
      const rowById = SqlSchema.findOneOption({
        Request: SessionId,
        Result: RowInDatabase,
        execute: (id) => sql`SELECT ${sql.literal(rowColumns)} FROM sessions WHERE id = ${id}`,
      });
      const projectByFolder = SqlSchema.findOne({
        Request: Schema.String,
        Result: ProjectInDatabase,
        execute: (folder) => sql`SELECT id, folder FROM projects WHERE folder = ${folder}`,
      });
      const projectById = SqlSchema.findOneOption({
        Request: ProjectId,
        Result: ProjectInDatabase,
        execute: (id) => sql`SELECT id, folder FROM projects WHERE id = ${id}`,
      });
      const sessionWithFolder = SqlSchema.findOneOption({
        Request: SessionId,
        Result: Schema.Struct({ ...SessionInDatabase.fields, folder: Schema.String }),
        execute: (id) =>
          sql`SELECT s.id, s.project_id, s.newest_change, s.changed_at, p.folder
              FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ${id}`,
      });

      // Runs a save under the list's lock, to its end, and tells the list what the save
      // changed of it, after the save.
      const saving = <A, E>(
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
                project: new Project(project),
                sessions: rows.filter((row) => row.project_id === project.id).map(toRow),
              }),
          ),
        });
      }).pipe(Effect.orDie);

      // Subscribed and read under the list's lock, so that every change told later is newer
      // than the whole list.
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

      const forFolder = Effect.fn("Projects.forFolder")(function* (folder: string) {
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
            return { project: new Project(yield* projectByFolder(normalised)), added };
          }),
        );
        const { project } = yield* saving(Effect.orDie(add), ({ added, project }) =>
          Effect.succeed(added.length > 0 ? [new ProjectAdded({ project })] : []),
        );
        return project;
      });

      const startSession = Effect.fn("Projects.startSession")(function* (projectId: ProjectId) {
        const id = SessionId.make(randomUUID());
        const now = yield* Clock.currentTimeMillis;
        // The Project is looked for under the list's lock, where the Session is saved. A new
        // Session's dates are the Host's clock, or one millisecond after the latest date when
        // that is not earlier, so that the dates keep rising.
        const start = Effect.gen(function* () {
          if (Option.isNone(yield* Effect.orDie(projectById(projectId)))) {
            return yield* new ProjectNotFound({ projectId });
          }
          const insert = sql.withTransaction(
            Effect.andThen(
              sql`INSERT INTO sessions (id, project_id, changed_at, started_at, last_activity)
                  VALUES (${id}, ${projectId},
                    MAX(${now}, COALESCE((SELECT MAX(changed_at) FROM sessions), -1) + 1),
                    ${now}, ${risingLastActivity(sql, now)})`,
              Effect.map(rowById(id), Option.getOrThrow),
            ),
          );
          return toRow(yield* Effect.orDie(insert));
        });
        return yield* saving(start, (row) => Effect.succeed([new SessionStarted({ row })]));
      });

      const session = (sessionId: SessionId) =>
        sessionWithFolder(sessionId).pipe(
          Effect.map(
            Option.map((record) => ({ session: toSession(record), folder: record.folder })),
          ),
          Effect.orDie,
        );

      // The Session's row before the save is read under the list's lock too, and compared
      // with the row after it.
      const savingSession = <A, E>(sessionId: SessionId, save: Effect.Effect<A, E>) =>
        saving(
          Effect.gen(function* () {
            const before = yield* Effect.orDie(rowById(sessionId));
            return { before, saved: yield* save };
          }),
          ({ before }) =>
            rowById(sessionId).pipe(
              Effect.map((after) =>
                Option.isNone(after) || sameRow(before, after.value)
                  ? []
                  : [new SessionRowChanged({ row: toRow(after.value) })],
              ),
              Effect.orDie,
            ),
        ).pipe(Effect.map(({ saved }) => saved));

      // The Session's row as a change of the list, when the save wrote it.
      const rowChanged = (sessionId: SessionId, written: ReadonlyArray<unknown>) =>
        written.length === 0
          ? Effect.succeed([])
          : rowById(sessionId).pipe(
              Effect.map(
                Option.match({
                  onNone: () => [],
                  onSome: (row) => [new SessionRowChanged({ row: toRow(row) })],
                }),
              ),
              Effect.orDie,
            );

      // The title is compared and written under the list's lock, where every other change of
      // the row is saved, a rename too, and only the title is written.
      const replaceTitle = (sessionId: SessionId, from: string, to: string) =>
        saving(
          Effect.orDie(
            sql<{ readonly id: string }>`UPDATE sessions SET title = ${to}
              WHERE id = ${sessionId} AND title = ${from} AND title_set_by_user = 0
              RETURNING id`,
          ),
          (replaced) => rowChanged(sessionId, replaced),
        ).pipe(Effect.map((replaced) => replaced.length > 0));

      // Written under the list's lock, so that a title call's answer that arrives after it is
      // dropped, and one that arrived before it is replaced. The list is told the row also
      // when the title stays the same, as the user's rename to the title it had.
      const rename = Effect.fn("Projects.rename")(function* (
        sessionId: SessionId,
        written: string,
      ) {
        const title = userTitle(written);
        if (title === null) {
          return yield* new RenameRefused({
            reason: "titleEmpty",
            message: "A Session's title cannot be empty.",
          });
        }
        const renamed = yield* saving(
          Effect.orDie(
            sql<{ readonly id: string }>`UPDATE sessions
              SET title = ${title}, title_set_by_user = 1
              WHERE id = ${sessionId} RETURNING id`,
          ),
          (written) => rowChanged(sessionId, written),
        );
        if (renamed.length === 0) {
          return yield* new RenameRefused({
            reason: "sessionNotFound",
            message: "The Host has no such Session.",
          });
        }
      });

      return Projects.of({
        openList,
        forFolder,
        startSession,
        session,
        savingSession,
        replaceTitle,
        rename,
      });
    }),
  );
}

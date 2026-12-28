import { Clock, Context, Effect, Layer, Option, PubSub, Semaphore, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

import { Database } from "./database/database.ts";
import {
  FolderRefused,
  ProjectAdded,
  ProjectChanged,
  ProjectId,
  ProjectNotFound,
  ProjectWithSessions,
  RenameRefused,
  SessionNotFound,
  SessionRowChanged,
  SessionStarted,
  WholeList,
} from "./shapes.ts";
import type {
  ListChange,
  ListUpdate,
  Project,
  Session,
  SessionId,
  SessionRow,
  TurnId,
} from "./shapes.ts";
import { risingLastActivity, rowChangeOf, toProject, toRow, toSession } from "./projects/rows.ts";
import { listStatements } from "./projects/statements.ts";
import { fittedTitle } from "./titles.ts";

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
    readonly forFolder: (folder: string) => Effect.Effect<Project, FolderRefused>;
    /**
     * Switches Project Trust for the Project, and tells the list the Project when that changed
     * it; the value it already has changes nothing.
     */
    readonly changeProjectTrust: (
      projectId: ProjectId,
      on: boolean,
    ) => Effect.Effect<void, ProjectNotFound>;
    /**
     * Whether Project Trust is on for the Project of the folder: for all Projects and for that
     * one; false for a folder that is no Project.
     */
    readonly projectTrustOn: (folder: string) => Effect.Effect<boolean>;
    /**
     * Starts a Session in the Project. Its id is none a deleted Session had, and its dates keep
     * rising.
     */
    readonly startSession: (projectId: ProjectId) => Effect.Effect<SessionRow, ProjectNotFound>;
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
     * characters, marked as set by the user; an empty title is refused. A title call's answer
     * that arrives after it is dropped, and one that arrived before it is replaced.
     */
    readonly rename: (sessionId: SessionId, written: string) => Effect.Effect<void, RenameRefused>;
    /**
     * Keeps that the user sees the Session now, by the Host's clock, unless it was seen later or
     * a Turn other than `endedTurn` is its newest that ended; of two tellings the later one stands.
     * A telling naming the newest ended Turn has seen its end, also one set in the clock's future.
     */
    readonly seen: (
      sessionId: SessionId,
      endedTurn: TurnId | null,
    ) => Effect.Effect<void, SessionNotFound>;
  }
>()("dm-bench/core/Projects") {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const sql = yield* Database;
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
            return { project: toProject(yield* projectByFolder(normalised)), added };
          }),
        );
        const { project } = yield* saveAndTellList(Effect.orDie(add), ({ added, project }) =>
          Effect.succeed(added.length > 0 ? [new ProjectAdded({ project })] : []),
        );
        return project;
      });

      const changeProjectTrust = Effect.fn("Projects.changeProjectTrust")(function* (
        projectId: ProjectId,
        on: boolean,
      ) {
        const changed = yield* saveAndTellList(
          Effect.orDie(
            Effect.gen(function* () {
              const before = yield* projectById(projectId);
              if (Option.isNone(before) || (before.value.project_trust === 1) === on) {
                return { found: Option.isSome(before), changed: Option.none<Project>() };
              }
              yield* sql`UPDATE projects SET project_trust = ${on ? 1 : 0} WHERE id = ${projectId}`;
              const after = toProject({ ...before.value, project_trust: on ? 1 : 0 });
              return { found: true, changed: Option.some(after) };
            }),
          ),
          ({ changed }) =>
            Effect.succeed(
              Option.match(changed, {
                onNone: () => [],
                onSome: (project) => [new ProjectChanged({ project })],
              }),
            ),
        );
        if (!changed.found) {
          return yield* new ProjectNotFound({ projectId });
        }
      });

      const projectTrustOn = (folder: string) =>
        Effect.map(
          trustRow(folder),
          Option.match({ onNone: () => false, onSome: ({ on }) => on === 1 }),
        ).pipe(Effect.orDie);

      const startSession = Effect.fn("Projects.startSession")(function* (projectId: ProjectId) {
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
              return Option.getOrThrow(yield* rowById(id));
            }),
          );
          return toRow(yield* Effect.orDie(insert));
        });
        return yield* saveAndTellList(start, (row) =>
          Effect.succeed([new SessionStarted({ row })]),
        );
      });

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
              WHERE id = ${sessionId} RETURNING id`,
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

      const seen = Effect.fn("Projects.seen")(function* (
        sessionId: SessionId,
        endedTurn: TurnId | null,
      ) {
        yield* savingSession(
          sessionId,
          Effect.gen(function* () {
            const row = yield* Effect.orDie(rowById(sessionId));
            if (Option.isNone(row)) {
              return yield* new SessionNotFound({ sessionId });
            }
            if (row.value.turn_ended_id !== endedTurn) {
              return;
            }
            const now = Math.max(yield* Clock.currentTimeMillis, row.value.turn_ended_at ?? 0);
            yield* Effect.orDie(
              sql`UPDATE sessions SET last_seen = MAX(COALESCE(last_seen, ${now}), ${now})
                  WHERE id = ${sessionId}`,
            );
          }),
        );
      });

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

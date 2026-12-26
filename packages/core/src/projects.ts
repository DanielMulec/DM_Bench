/**
 * The Projects and their Sessions, as the Core keeps them in its database.
 */
import { Clock, Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

import { Database } from "./database/database.ts";
import {
  FolderRefused,
  Project,
  ProjectId,
  ProjectNotFound,
  ProjectWithSessions,
  Session,
  SessionId,
} from "./shapes.ts";

const ProjectRow = Schema.Struct({ id: ProjectId, folder: Schema.String });
const SessionRow = Schema.Struct({
  id: SessionId,
  project_id: ProjectId,
  newest_change: Schema.Int,
  changed_at: Schema.Int,
});

const toSession = (row: typeof SessionRow.Type) =>
  new Session({
    id: row.id,
    projectId: row.project_id,
    newestChange: row.newest_change,
    changedAt: DateTime.makeUnsafe(row.changed_at),
  });

const sessionColumns = "id, project_id, newest_change, changed_at";

export class Projects extends Context.Service<
  Projects,
  {
    readonly list: Effect.Effect<ReadonlyArray<ProjectWithSessions>>;
    readonly forFolder: (folder: string) => Effect.Effect<Project, FolderRefused>;
    readonly startSession: (projectId: ProjectId) => Effect.Effect<Session, ProjectNotFound>;
    /** A Session with the folder of its Project, if there is such a Session. */
    readonly session: (
      sessionId: SessionId,
    ) => Effect.Effect<Option.Option<{ readonly session: Session; readonly folder: string }>>;
  }
>()("dm-bench/core/Projects") {
  static readonly layer = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const sql = yield* Database;

      const allProjects = SqlSchema.findAll({
        Request: Schema.Void,
        Result: ProjectRow,
        execute: () => sql`SELECT id, folder FROM projects ORDER BY rowid`,
      });
      const allSessions = SqlSchema.findAll({
        Request: Schema.Void,
        Result: SessionRow,
        execute: () => sql`SELECT ${sql.literal(sessionColumns)} FROM sessions ORDER BY rowid`,
      });
      const projectByFolder = SqlSchema.findOne({
        Request: Schema.String,
        Result: ProjectRow,
        execute: (folder) => sql`SELECT id, folder FROM projects WHERE folder = ${folder}`,
      });
      const projectById = SqlSchema.findOneOption({
        Request: ProjectId,
        Result: ProjectRow,
        execute: (id) => sql`SELECT id, folder FROM projects WHERE id = ${id}`,
      });
      const sessionById = SqlSchema.findOne({
        Request: SessionId,
        Result: SessionRow,
        execute: (id) => sql`SELECT ${sql.literal(sessionColumns)} FROM sessions WHERE id = ${id}`,
      });
      const sessionWithFolder = SqlSchema.findOneOption({
        Request: SessionId,
        Result: Schema.Struct({ ...SessionRow.fields, folder: Schema.String }),
        execute: (id) =>
          sql`SELECT s.id, s.project_id, s.newest_change, s.changed_at, p.folder
              FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ${id}`,
      });

      const list = Effect.gen(function* () {
        const projects = yield* allProjects();
        const sessions = yield* allSessions();
        return projects.map(
          (project) =>
            new ProjectWithSessions({
              project: new Project(project),
              sessions: sessions
                .filter((session) => session.project_id === project.id)
                .map(toSession),
            }),
        );
      }).pipe(Effect.orDie);

      const forFolder = Effect.fn("Projects.forFolder")(function* (folder: string) {
        if (!isAbsolute(folder)) {
          return yield* new FolderRefused({
            folder,
            message: "A Project's folder is named by its absolute path.",
          });
        }
        const normalised = resolve(folder);
        const id = ProjectId.make(randomUUID());
        return yield* sql
          .withTransaction(
            Effect.andThen(
              sql`INSERT INTO projects (id, folder) VALUES (${id}, ${normalised}) ON CONFLICT (folder) DO NOTHING`,
              projectByFolder(normalised),
            ),
          )
          .pipe(
            Effect.map((row) => new Project(row)),
            Effect.orDie,
          );
      });

      const startSession = Effect.fn("Projects.startSession")(function* (projectId: ProjectId) {
        const project = yield* Effect.orDie(projectById(projectId));
        if (project._tag === "None") {
          return yield* new ProjectNotFound({ projectId });
        }
        const id = SessionId.make(randomUUID());
        const now = yield* Clock.currentTimeMillis;
        // A new Session's date is the Host's clock, or one millisecond after the latest date
        // when that is not earlier, so that the dates keep rising.
        return yield* sql
          .withTransaction(
            Effect.andThen(
              sql`INSERT INTO sessions (id, project_id, changed_at)
                  VALUES (${id}, ${projectId},
                    MAX(${now}, COALESCE((SELECT MAX(changed_at) FROM sessions), -1) + 1))`,
              sessionById(id),
            ),
          )
          .pipe(Effect.map(toSession), Effect.orDie);
      });

      const session = (sessionId: SessionId) =>
        sessionWithFolder(sessionId).pipe(
          Effect.map(Option.map((row) => ({ session: toSession(row), folder: row.folder }))),
          Effect.orDie,
        );

      return Projects.of({ list, forFolder, startSession, session });
    }),
  );
}

/**
 * The Projects and their Sessions, as the Core keeps them in its database.
 */
import { Context, Effect, Layer, Schema } from "effect";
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
});

const toSession = (row: typeof SessionRow.Type) =>
  new Session({ id: row.id, projectId: row.project_id, newestChange: row.newest_change });

export class Projects extends Context.Service<
  Projects,
  {
    readonly list: Effect.Effect<ReadonlyArray<ProjectWithSessions>>;
    readonly forFolder: (folder: string) => Effect.Effect<Project, FolderRefused>;
    readonly startSession: (projectId: ProjectId) => Effect.Effect<Session, ProjectNotFound>;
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
        execute: () => sql`SELECT id, project_id, newest_change FROM sessions ORDER BY rowid`,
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
        execute: (id) => sql`SELECT id, project_id, newest_change FROM sessions WHERE id = ${id}`,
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
        return yield* Effect.andThen(
          sql`INSERT INTO sessions (id, project_id) VALUES (${id}, ${projectId})`,
          sessionById(id),
        ).pipe(Effect.map(toSession), Effect.orDie);
      });

      return Projects.of({ list, forFolder, startSession });
    }),
  );
}

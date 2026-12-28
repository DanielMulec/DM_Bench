import { Effect, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { randomUUID } from "node:crypto";

import type { Database } from "../database/database.ts";
import { ProjectId, SessionId } from "../shapes.ts";
import {
  ProjectInDatabase,
  RowInDatabase,
  rowColumns,
  rowSource,
  SessionInDatabase,
} from "./rows.ts";

export const listStatements = (sql: Database["Service"]) => {
  const allProjects = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectInDatabase,
    execute: () => sql`SELECT id, folder, project_trust FROM projects ORDER BY rowid`,
  });
  const allRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: RowInDatabase,
    execute: () =>
      sql`SELECT ${sql.literal(rowColumns)} FROM ${sql.literal(rowSource)}
          ORDER BY sessions.last_activity DESC, sessions.session_order DESC`,
  });
  const rowById = SqlSchema.findOneOption({
    Request: SessionId,
    Result: RowInDatabase,
    execute: (id) =>
      sql`SELECT ${sql.literal(rowColumns)} FROM ${sql.literal(rowSource)}
          WHERE sessions.id = ${id}`,
  });
  const projectByFolder = SqlSchema.findOne({
    Request: Schema.String,
    Result: ProjectInDatabase,
    execute: (folder) =>
      sql`SELECT id, folder, project_trust FROM projects WHERE folder = ${folder}`,
  });
  const projectById = SqlSchema.findOneOption({
    Request: ProjectId,
    Result: ProjectInDatabase,
    execute: (id) => sql`SELECT id, folder, project_trust FROM projects WHERE id = ${id}`,
  });
  const projectTrustOn = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ on: Schema.Literals([0, 1]) }),
    execute: (folder) =>
      sql`SELECT (p.project_trust = 1 AND b.project_trust = 1) AS "on"
          FROM projects p, bench_settings b WHERE p.folder = ${folder} AND b.id = 1`,
  });
  const sessionWithFolder = SqlSchema.findOneOption({
    Request: SessionId,
    Result: Schema.Struct({
      ...SessionInDatabase.fields,
      folder: Schema.String,
      title: Schema.NullOr(Schema.String),
    }),
    execute: (id) =>
      sql`SELECT s.id, s.project_id, s.newest_change, s.changed_at, s.title, p.folder
          FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ${id}`,
  });

  const idNoDeletedSessionHad = Effect.gen(function* () {
    for (;;) {
      const id = SessionId.make(randomUUID());
      const marked = yield* sql<{ readonly id: string }>`
        SELECT id FROM deleted_sessions WHERE id = ${id}`;
      if (marked.length === 0) {
        return id;
      }
    }
  });

  return {
    allProjects,
    allRows,
    rowById,
    projectByFolder,
    projectById,
    projectTrustOn,
    sessionWithFolder,
    idNoDeletedSessionHad,
  };
};

/**
 * The one numbered list of migrations that tells the format of the Core's data. A step is
 * only ever added at the end; a step that shipped is never changed.
 */
import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

export const coreMigrations: ReadonlyArray<Migration> = [
  {
    id: 1,
    name: "projects-and-sessions",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          folder TEXT NOT NULL UNIQUE
        ) STRICT
      `;
      yield* sql`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id),
          newest_change INTEGER NOT NULL DEFAULT 0
        ) STRICT
      `;
      yield* sql`CREATE INDEX sessions_by_project ON sessions (project_id)`;
    }),
  },
];

/**
 * The one numbered list of migrations that tells the format of the Core's data. A step is
 * only ever added at the end; a step that shipped is never changed.
 */
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { randomUUID } from "node:crypto";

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
  {
    id: 2,
    name: "host-id-and-session-dates",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The Host's own id, made once, under which a Client files what it holds of this Host.
      yield* sql`
        CREATE TABLE host (
          id TEXT PRIMARY KEY
        ) STRICT
      `;
      yield* sql`INSERT INTO host (id) VALUES (${randomUUID()})`;
      // When a Session last changed, in milliseconds since 1970.
      yield* sql`ALTER TABLE sessions ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0`;
      // The Sessions from before keep the order they were started in, as dates in the first
      // moments of 1970, before every Session started from now on.
      yield* sql`UPDATE sessions SET changed_at = rowid`;
    }),
  },
];

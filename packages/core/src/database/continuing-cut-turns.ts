import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

export const continuingCutTurns: Migration = {
  id: 26,
  name: "continuing-cut-turns",
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      ALTER TABLE bench_settings ADD COLUMN
        continue_cut_turns INTEGER NOT NULL DEFAULT 1 CHECK (continue_cut_turns IN (0, 1))
    `;
    yield* sql`ALTER TABLE turns ADD COLUMN continues TEXT`;
    yield* sql`ALTER TABLE sessions ADD COLUMN continuations_cut INTEGER NOT NULL DEFAULT 0`;
    yield* sql`
      CREATE TABLE host_runs (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        stopped_cleanly INTEGER NOT NULL CHECK (stopped_cleanly IN (0, 1))
      ) STRICT
    `;
    yield* sql`INSERT INTO host_runs (id, stopped_cleanly) VALUES (1, 0)`;
  }),
};

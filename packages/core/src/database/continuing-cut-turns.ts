import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

// `host_runs`: 1 once the last run of the Host stopped cleanly. `turns.continues`: the cut Turn DM Bench's
// own message goes on with, else null. `sessions.continuations_cut`: how many of those a crash cut in a
// row, counted at the Host's start (#108).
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

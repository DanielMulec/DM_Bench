import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

// `owed_work` refers to no Session, as a deleted one's leftovers are owed after it (ADR 0024). `tries`
// counts a piece's begun tries, `available_at` is when the next may begin after a failed one, in ms
// since 1970. `title_revision` numbers the titles set, and `name_given_up` is one no try wrote.
export const owedWorkOfEveryKind: Migration = {
  id: 24,
  name: "owed-work-of-every-kind",
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE owed_work_with_tries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        piece TEXT NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER
      ) STRICT
    `;
    yield* sql`
      INSERT INTO owed_work_with_tries (id, session_id, kind, piece)
      SELECT id, session_id, kind, piece FROM owed_work ORDER BY id
    `;
    yield* sql`DROP TABLE owed_work`;
    yield* sql`ALTER TABLE owed_work_with_tries RENAME TO owed_work`;
    yield* sql`CREATE INDEX owed_work_by_session ON owed_work (session_id)`;
    yield* sql`
      INSERT INTO owed_work (session_id, kind, piece)
      SELECT session_id, 'secondSnapshot', json_object('turn', id, 'captured', NULL) FROM turns
      WHERE end_reason = 'hostStopped' AND snapshots IS NOT NULL
        AND json_extract(snapshots, '$.after') IS NULL
      ORDER BY started_at, rowid
    `;
    yield* sql`ALTER TABLE sessions ADD COLUMN title_revision INTEGER NOT NULL DEFAULT 0`;
    yield* sql`ALTER TABLE harness_conversations ADD COLUMN name_given_up INTEGER`;
  }),
};

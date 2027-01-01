import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

export const workingFoldersOfTurns: Migration = {
  id: 29,
  name: "working-folders-of-turns",
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE turns ADD COLUMN working_folder TEXT`;
    yield* sql`
      UPDATE turns SET working_folder = (SELECT p.folder
        FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = turns.session_id)
    `;
  }),
};

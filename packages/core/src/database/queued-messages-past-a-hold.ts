import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

export const queuedMessagesPastAHold: Migration = {
  id: 27,
  name: "queued-messages-past-a-hold",
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      ALTER TABLE queued_messages ADD COLUMN
        skips_hold INTEGER NOT NULL DEFAULT 0 CHECK (skips_hold IN (0, 1))
    `;
  }),
};

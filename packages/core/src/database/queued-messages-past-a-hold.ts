import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "./database.ts";

/**
 * `skips_hold`: 1 for a Queued Message that goes out although its Session's queue is held or a question
 * a restart left open waits for its answer.
 */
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

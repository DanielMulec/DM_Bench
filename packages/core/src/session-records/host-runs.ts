import { Effect } from "effect";

import type { Database } from "../database/database.ts";

/** The note a Host leaves as it stops cleanly, which tells its next start whether a crash came before. */
export const hostRunStatements = (sql: Database["Service"]) => {
  const note = (stoppedCleanly: 0 | 1) =>
    sql`UPDATE host_runs SET stopped_cleanly = ${stoppedCleanly} WHERE id = 1`.pipe(Effect.asVoid);

  return {
    lastStoppedCleanly: Effect.map(
      sql<{ readonly stopped_cleanly: 0 | 1 }>`SELECT stopped_cleanly FROM host_runs WHERE id = 1`,
      (rows) => rows[0]?.stopped_cleanly === 1,
    ),
    noteRunning: note(0),
    noteCleanStop: note(1),
  };
};

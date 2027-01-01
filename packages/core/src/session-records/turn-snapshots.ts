import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import { TurnSnapshots } from "../shapes.ts";
import type { SessionId, TurnId } from "../shapes.ts";
import { shownTurnCondition } from "./shown-turns.ts";

export const turnSnapshotStatements = (sql: Database["Service"]) => {
  const shown = sql.literal(shownTurnCondition("turns"));

  const newestBeside = SqlSchema.findOneOption({
    Request: Schema.Struct({ sessionId: Schema.String, turn: Schema.String }),
    Result: Schema.Struct({
      snapshots: Schema.NullOr(Schema.fromJsonString(TurnSnapshots)),
      working_folder: Schema.NullOr(Schema.String),
    }),
    execute: ({ sessionId, turn }) =>
      sql`SELECT snapshots, working_folder FROM turns
          WHERE session_id = ${sessionId} AND id <> ${turn} AND ${shown}
          ORDER BY rowid DESC LIMIT 1`,
  });

  const ofTurnBefore = (sessionId: SessionId, turn: TurnId, workingFolder: string) =>
    newestBeside({ sessionId, turn }).pipe(
      Effect.map(
        Option.flatMap(({ snapshots, working_folder }) =>
          working_folder === workingFolder ? Option.fromNullOr(snapshots) : Option.none(),
        ),
      ),
      Effect.orDie,
    );

  return { ofTurnBefore };
};

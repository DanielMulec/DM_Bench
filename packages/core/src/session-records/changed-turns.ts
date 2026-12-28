import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import { beginningOf } from "../titles.ts";
import {
  BackgroundTask,
  ChangedTurn,
  ChangedTurns,
  HarnessStarted,
  OpenedByHarness,
  OpenedByMessage,
  SessionItemId,
  TurnId,
  TurnSnapshots,
  UserMessage,
} from "../shapes.ts";
import type { BackgroundTaskKind, SessionId, SnapshotOutcome } from "../shapes.ts";
import type { RecordStatements } from "./statements.ts";

const ChangedTurnRow = Schema.Struct({
  id: TurnId,
  number: Schema.Int,
  file_count: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
  harness_started: Schema.NullOr(Schema.fromJsonString(HarnessStarted)),
});

const encodeChangedTurns = Schema.encodeSync(Schema.fromJsonString(ChangedTurns));

/** Whether two lists of a Session's Turns that changed files hold the same. */
export const sameChangedTurns = (a: ChangedTurns, b: ChangedTurns): boolean =>
  encodeChangedTurns(a) === encodeChangedTurns(b);

const notARepository = (outcome: SnapshotOutcome | null | undefined): boolean =>
  outcome?._tag === "NoSnapshot" && outcome.reason === "notARepository";

/** Reads the light list of a Session's Turns that changed files from the Session Record. */
export const changedTurnsStatements = (sql: Database["Service"], statements: RecordStatements) => {
  const changedTurns = SqlSchema.findAll({
    Request: Schema.String,
    Result: ChangedTurnRow,
    execute: (sessionId) =>
      sql`SELECT id, number, file_count, added, removed, harness_started FROM (
            SELECT id, harness_started,
              ROW_NUMBER() OVER (ORDER BY started_at, rowid) AS number,
              json_extract(changes, '$.fileCount') AS file_count,
              json_extract(changes, '$.added') AS added,
              json_extract(changes, '$.removed') AS removed
            FROM turns WHERE session_id = ${sessionId})
          WHERE file_count > 0 ORDER BY number`,
  });

  const firstMessages = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ turn_id: TurnId, content: Schema.fromJsonString(UserMessage) }),
    execute: (sessionId) =>
      sql`SELECT i.turn_id, i.content FROM session_items i JOIN turns t ON t.id = i.turn_id
          WHERE i.session_id = ${sessionId} AND i.kind = ${UserMessage.identifier}
            AND t.harness_started IS NULL AND json_extract(t.changes, '$.fileCount') > 0
            AND i.position = (SELECT MIN(m.position) FROM session_items m
              WHERE m.session_id = i.session_id AND m.turn_id = i.turn_id
                AND m.kind = ${UserMessage.identifier})`,
  });

  const tasks = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ id: SessionItemId, content: Schema.fromJsonString(BackgroundTask) }),
    execute: (sessionId) =>
      sql`SELECT id, content FROM session_items
          WHERE session_id = ${sessionId} AND kind = ${BackgroundTask.identifier}`,
  });

  const newestSnapshots = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ snapshots: Schema.NullOr(Schema.fromJsonString(TurnSnapshots)) }),
    execute: (sessionId) =>
      sql`SELECT snapshots FROM turns WHERE session_id = ${sessionId}
          ORDER BY started_at DESC, rowid DESC LIMIT 1`,
  });

  const openingOf = (
    row: typeof ChangedTurnRow.Type,
    messages: ReadonlyMap<TurnId, string>,
    kinds: ReadonlyMap<SessionItemId, BackgroundTaskKind>,
  ) =>
    row.harness_started === null
      ? new OpenedByMessage({ begins: beginningOf(messages.get(row.id) ?? "") })
      : new OpenedByHarness({
          after:
            row.harness_started.task === null
              ? null
              : (kinds.get(row.harness_started.task) ?? null),
        });

  const changedTurnsOf = Effect.fnUntraced(
    function* (sessionId: SessionId) {
      if (!(yield* statements.sessionHere(sessionId))) {
        return Option.none<ChangedTurns>();
      }
      const rows = yield* changedTurns(sessionId);
      const messages = new Map(
        (yield* firstMessages(sessionId)).map((row) => [row.turn_id, row.content.text]),
      );
      const kinds = new Map((yield* tasks(sessionId)).map((row) => [row.id, row.content.kind]));
      const newest = Option.getOrUndefined(yield* newestSnapshots(sessionId))?.snapshots;
      return Option.some(
        new ChangedTurns({
          turns: rows.map(
            (row) =>
              new ChangedTurn({
                id: row.id,
                number: row.number,
                opening: openingOf(row, messages, kinds),
                fileCount: row.file_count,
                added: row.added,
                removed: row.removed,
              }),
          ),
          notARepository: notARepository(newest?.before) || notARepository(newest?.after),
        }),
      );
    },
    Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
  );

  return { changedTurnsOf };
};

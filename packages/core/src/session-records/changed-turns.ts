import { Effect, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import type { Database } from "../database/database.ts";
import { firstTitle } from "../titles.ts";
import {
  BackgroundTask,
  ChangedTurn,
  ChangedTurns,
  HarnessStarted,
  OpenedByHarness,
  OpenedByMessage,
  SessionItemId,
  TurnChanges,
  TurnId,
  TurnSnapshots,
  UserMessage,
} from "../shapes.ts";
import type { SessionId, SnapshotOutcome } from "../shapes.ts";
import type { RecordStatements } from "./statements.ts";

const TurnOfList = Schema.Struct({
  id: TurnId,
  snapshots: Schema.NullOr(Schema.fromJsonString(TurnSnapshots)),
  changes: Schema.NullOr(Schema.fromJsonString(TurnChanges)),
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
  const turnsOf = SqlSchema.findAll({
    Request: Schema.String,
    Result: TurnOfList,
    execute: (sessionId) =>
      sql`SELECT id, snapshots, changes, harness_started FROM turns
          WHERE session_id = ${sessionId} ORDER BY started_at, rowid`,
  });

  const messagesOf = SqlSchema.findAll({
    Request: Schema.Struct({ sessionId: Schema.String, turns: Schema.Array(Schema.String) }),
    Result: Schema.Struct({ turn_id: TurnId, content: Schema.fromJsonString(UserMessage) }),
    execute: ({ sessionId, turns }) =>
      sql`SELECT turn_id, content FROM session_items
          WHERE session_id = ${sessionId} AND kind = ${UserMessage.identifier}
            AND turn_id IN ${sql.in(turns)}
          ORDER BY position`,
  });

  const tasksOf = SqlSchema.findAll({
    Request: Schema.Struct({ sessionId: Schema.String, ids: Schema.Array(Schema.String) }),
    Result: Schema.Struct({ id: SessionItemId, content: Schema.fromJsonString(BackgroundTask) }),
    execute: ({ ids, sessionId }) =>
      sql`SELECT id, content FROM session_items
          WHERE session_id = ${sessionId} AND kind = ${BackgroundTask.identifier}
            AND id IN ${sql.in(ids)}`,
  });

  const firstMessages = Effect.fnUntraced(function* (
    sessionId: SessionId,
    turns: ReadonlyArray<TurnId>,
  ) {
    const first = new Map<TurnId, string>();
    if (turns.length === 0) {
      return first;
    }
    for (const row of yield* messagesOf({ sessionId, turns })) {
      if (!first.has(row.turn_id)) {
        first.set(row.turn_id, row.content.text);
      }
    }
    return first;
  });

  const taskKinds = Effect.fnUntraced(function* (
    sessionId: SessionId,
    ids: ReadonlyArray<SessionItemId>,
  ) {
    const rows = ids.length === 0 ? [] : yield* tasksOf({ sessionId, ids });
    return new Map(rows.map((row) => [row.id, row.content.kind]));
  });

  const changedTurnsOf = Effect.fnUntraced(
    function* (sessionId: SessionId) {
      if (!(yield* statements.sessionHere(sessionId))) {
        return Option.none<ChangedTurns>();
      }
      const all = yield* turnsOf(sessionId);
      const changed = all.flatMap((turn, at) =>
        turn.changes !== null && turn.changes.fileCount > 0
          ? [{ turn, changes: turn.changes, number: at + 1 }]
          : [],
      );
      const messages = yield* firstMessages(
        sessionId,
        changed.flatMap(({ turn }) => (turn.harness_started === null ? [turn.id] : [])),
      );
      const kinds = yield* taskKinds(
        sessionId,
        changed.flatMap(({ turn }) => turn.harness_started?.task ?? null ?? []),
      );
      const newest = all.at(-1)?.snapshots;
      return Option.some(
        new ChangedTurns({
          turns: changed.map(
            ({ changes, number, turn }) =>
              new ChangedTurn({
                id: turn.id,
                number,
                opening:
                  turn.harness_started === null
                    ? new OpenedByMessage({ begins: firstTitle(messages.get(turn.id) ?? "") ?? "" })
                    : new OpenedByHarness({
                        after:
                          turn.harness_started.task === null
                            ? null
                            : (kinds.get(turn.harness_started.task) ?? null),
                      }),
                fileCount: changes.fileCount,
                added: changes.added,
                removed: changes.removed,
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

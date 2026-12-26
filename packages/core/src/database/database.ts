/**
 * Opens the Core's one database file in the Data Folder, with the settings it needs, and
 * brings its format up to date from the one numbered list of migrations.
 */
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { makeSqlClient } from "./sqlite.ts";

/** One step of the data's format. Its id is its place in the numbered list. */
export interface Migration {
  readonly id: number;
  readonly name: string;
  readonly up: Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>;
}

export class DatabaseRefused extends Schema.TaggedError<
  DatabaseRefused,
  { readonly brand: unique symbol }
>()("DatabaseRefused", {
  message: Schema.String,
}) {}

const migrationsTable = "dm_bench_migrations";

interface RecordedMigration {
  readonly id: number;
  readonly name: string;
}

const isRecordedMigration = Schema.is(Schema.Struct({ id: Schema.Int, name: Schema.String }));

const openFile = (file: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => new DatabaseSync(file),
      catch: (cause) =>
        new DatabaseRefused({
          message: `The database ${file} could not be opened: ${String(cause)}`,
        }),
    }),
    (db) => Effect.sync(() => db.close()),
  );

const readOnly = (file: string) =>
  Effect.try({
    try: () => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return {
          isNew: db.prepare("PRAGMA page_count").get()?.["page_count"] === 0,
          recorded: readRecordedMigrations(db),
        };
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      new DatabaseRefused({ message: `The database ${file} could not be read: ${String(cause)}` }),
  });

const readRecordedMigrations = (db: DatabaseSync): ReadonlyArray<RecordedMigration> => {
  const table = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(migrationsTable);
  if (table === undefined) {
    return [];
  }
  return db
    .prepare(`SELECT id, name FROM ${migrationsTable} ORDER BY id`)
    .all()
    .filter(isRecordedMigration);
};

// Runs before anything is written, so that a refused start changes nothing.
const checkKnown = (
  file: string,
  recorded: ReadonlyArray<RecordedMigration>,
  migrations: ReadonlyArray<Migration>,
) => {
  const unknown = recorded.find(
    (entry) =>
      !migrations.some((migration) => migration.id === entry.id && migration.name === entry.name),
  );
  return unknown === undefined
    ? Effect.void
    : Effect.fail(
        new DatabaseRefused({
          message:
            `The database ${file} holds migration ${unknown.id} "${unknown.name}", which this DM Bench ` +
            `does not know. Start a DM Bench that knows migration ${unknown.id} "${unknown.name}".`,
        }),
      );
};

const configure = (file: string, db: DatabaseSync, isNew: boolean) =>
  Effect.try({
    try: () => {
      if (isNew) {
        // Has to be chosen before the first table exists.
        db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      }
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec("PRAGMA checkpoint_fullfsync = ON");
      db.exec("PRAGMA foreign_keys = ON");
      db.exec("PRAGMA busy_timeout = 5000");
    },
    catch: (cause) =>
      new DatabaseRefused({
        message: `The database ${file} could not be set up: ${String(cause)}`,
      }),
  });

const migrate = Effect.fnUntraced(function* (
  recorded: ReadonlyArray<RecordedMigration>,
  migrations: ReadonlyArray<Migration>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(
    `CREATE TABLE IF NOT EXISTS ${migrationsTable} (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT`,
  );
  const pending = migrations
    .filter((migration) => !recorded.some((entry) => entry.id === migration.id))
    .toSorted((a, b) => a.id - b.id);
  for (const migration of pending) {
    const appliedAt = DateTime.formatIso(yield* DateTime.now);
    // A step that fails is undone with its record.
    yield* sql.withTransaction(
      Effect.andThen(
        migration.up,
        sql`INSERT INTO ${sql(migrationsTable)} (id, name, applied_at)
            VALUES (${migration.id}, ${migration.name}, ${appliedAt})`,
      ),
    );
  }
});

export class Database extends Context.Service<Database, SqlClient.SqlClient>()(
  "dm-bench/core/database/Database",
) {
  /** Opens the database file, refusing a format this DM Bench does not know. */
  static readonly layer = (file: string, migrations: ReadonlyArray<Migration>) =>
    Layer.effect(
      Database,
      Effect.gen(function* () {
        // The format is read on a read-only connection first: a refused start writes
        // nothing, not even the checkpoint that closing a writing connection can make.
        const { isNew, recorded } = existsSync(file)
          ? yield* readOnly(file)
          : { isNew: true, recorded: [] };
        yield* checkKnown(file, recorded, migrations);
        const db = yield* openFile(file);
        yield* configure(file, db, isNew);
        const sql = yield* makeSqlClient(db);
        yield* migrate(recorded, migrations).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(
            (cause) =>
              new DatabaseRefused({
                message: `The database ${file} could not be migrated: ${cause.message}`,
              }),
          ),
        );
        return sql;
      }),
    );
}

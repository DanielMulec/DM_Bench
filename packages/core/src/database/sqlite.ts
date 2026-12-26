/**
 * The Core's one connection to its database file, behind Effect's interface for SQL.
 *
 * All access to the Core's database goes through this part (ADR 0029). It runs on one
 * connection on the Host's own thread, through Node's built-in `node:sqlite` (ADR 0028).
 * When worker threads come, they come here, and no caller changes.
 */
import { Effect, Semaphore, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, SqlError, Statement } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

const failure = (operation: string, message: string) => (cause: unknown) => {
  // node:sqlite names the SQLite result code `errcode`; Effect's classifier reads `errno`.
  if (cause instanceof Error && "errcode" in cause && !("errno" in cause)) {
    Object.assign(cause, { errno: cause.errcode });
  }
  return new SqlError.SqlError({
    reason: SqlError.classifySqliteError(cause, { message, operation }),
  });
};

const isRow = (row: unknown): row is ReadonlyArray<unknown> => Array.isArray(row);

const asInputs = (params: ReadonlyArray<unknown>): Array<SQLInputValue> =>
  params.map((param) => {
    if (param === undefined) {
      return null;
    }
    if (typeof param === "boolean") {
      return param ? 1 : 0;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SQL compiler hands over only bindable values
    return param as SQLInputValue;
  });

const all = (statement: StatementSync, params: ReadonlyArray<unknown>) =>
  Effect.try({
    try: (): ReadonlyArray<object> => statement.all(...asInputs(params)),
    catch: failure("execute", "Failed to execute statement"),
  });

const values = (statement: StatementSync, params: ReadonlyArray<unknown>) =>
  Effect.try({
    try: () => {
      statement.setReturnArrays(true);
      try {
        const rows: ReadonlyArray<unknown> = statement.all(...asInputs(params));
        return rows.filter(isRow);
      } finally {
        statement.setReturnArrays(false);
      }
    },
    catch: failure("execute", "Failed to execute statement"),
  });

const makeConnection = (db: DatabaseSync) => {
  const prepared = new Map<string, StatementSync>();
  const prepareUncached = (sql: string) =>
    Effect.try({
      try: () => db.prepare(sql),
      catch: failure("prepare", "Failed to prepare statement"),
    });
  const prepare = (sql: string) => {
    const cached = prepared.get(sql);
    return cached === undefined
      ? Effect.tap(prepareUncached(sql), (statement) =>
          Effect.sync(() => prepared.set(sql, statement)),
        )
      : Effect.succeed(cached);
  };
  const unprepared = (sql: string, params: ReadonlyArray<unknown>) =>
    Effect.flatMap(prepareUncached(sql), (statement) =>
      Effect.try({
        try: (): ReadonlyArray<object> => {
          if (statement.columns().length > 0) {
            return statement.all(...asInputs(params));
          }
          statement.run(...asInputs(params));
          return [];
        },
        catch: failure("execute", "Failed to execute statement"),
      }),
    );

  const connection: SqlConnection.Connection & { readonly isTransaction: () => boolean } = {
    isTransaction: () => db.isTransaction,
    execute: (sql, params, transformRows) =>
      prepare(sql).pipe(
        Effect.flatMap((statement) => all(statement, params)),
        Effect.map((rows) => (transformRows === undefined ? rows : transformRows(rows))),
      ),
    executeRaw: (sql, params) =>
      Effect.flatMap(prepare(sql), (statement) => all(statement, params)),
    executeValues: (sql, params) =>
      Effect.flatMap(prepare(sql), (statement) => values(statement, params)),
    executeValuesUnprepared: (sql, params) =>
      Effect.flatMap(prepareUncached(sql), (statement) => values(statement, params)),
    executeUnprepared: (sql, params, transformRows) =>
      Effect.map(unprepared(sql, params), (rows) =>
        transformRows === undefined ? rows : transformRows(rows),
      ),
    executeStream: () => Stream.die("The Core's database does not stream rows"),
  };
  return connection;
};

/**
 * Makes Effect's SQL client on an open database. The database is closed by whoever
 * opened it.
 */
export const makeSqlClient = Effect.fnUntraced(function* (db: DatabaseSync) {
  const connection = makeConnection(db);
  const { acquirer, borrower, isTransaction, onCommitFailure, transactionAcquirer } =
    SqlClient.makeSqliteAcquirers({
      connection: Effect.succeed(connection),
      semaphore: yield* Semaphore.make(1),
      isTransaction: (conn) => conn.isTransaction(),
    });
  return yield* SqlClient.make({
    driver: "dm-bench-node-sqlite",
    acquirer,
    borrower,
    transactionAcquirer,
    onCommitFailure,
    isTransaction,
    compiler: Statement.makeCompilerSqlite(),
    releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
    beginTransaction: "BEGIN IMMEDIATE",
    spanAttributes: [["db.system.name", "sqlite"]],
  }).pipe(Effect.provide(Reactivity.layer));
});

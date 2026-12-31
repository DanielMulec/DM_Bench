import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";

import type { Migration } from "../database/database.ts";
import { coreMigrations } from "../host.ts";
import type { HostModule } from "../host.ts";
import { hostOfItsOwn, throwawayDataFolder } from "./warm-streams.ts";

/**
 * A Host's one connection to its database, for a Host started with its `migrations`, which hand it
 * over: as `hostWithItsDatabase` has it, also for a Host that the test starts by itself.
 */
export const heldDatabase = () => {
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the client a migration is given (database.ts)
  const handedOver = Deferred.makeUnsafe<SqlClient.SqlClient>();
  const migrations: ReadonlyArray<Migration> = [
    ...coreMigrations,
    {
      id: coreMigrations.length + 1,
      name: "a test takes the connection",
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the client a migration is given (database.ts)
      up: Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.asVoid(Deferred.succeed(handedOver, sql)),
      ),
    },
  ];
  const hold = Effect.gen(function* () {
    const sql = yield* Deferred.await(handedOver);
    const [held, over] = [yield* Deferred.make<void>(), yield* Deferred.make<string>()];
    const holding = yield* Effect.forkScoped(
      sql.withTransaction(
        Deferred.succeed(held, undefined).pipe(
          Effect.andThen(Deferred.await(over)),
          Effect.flatMap((last) => sql.unsafe(last)),
        ),
      ),
      { startImmediately: true },
    );
    return {
      held: Deferred.await(held),
      letGoAfter: (last: string) =>
        Effect.andThen(Deferred.succeed(over, last), Fiber.join(holding)),
    };
  });
  return {
    migrations,
    hold: Effect.gen(function* () {
      let current = yield* hold;
      yield* current.held;
      return {
        letGo: Effect.suspend(() => current.letGoAfter("SELECT 1")),
        letGoAfter: (last: string) => Effect.suspend(() => current.letGoAfter(last)),
        letOneThrough: Effect.gen(function* () {
          const before = current;
          current = yield* hold;
          yield* before.letGoAfter("SELECT 1");
          yield* current.held;
        }),
      };
    }),
  };
};

/**
 * A Host with a Client of it, whose one connection to its `database` the test can `hold` until it lets
 * go, `letGoAfter` a last change of its own: what the Host asks meanwhile waits, and goes ahead in the
 * order it was asked, by `letOneThrough` one at a time.
 */
export const hostWithItsDatabase = Effect.fnUntraced(function* (fixture: {
  readonly module: HostModule;
}) {
  const dataFolder = yield* throwawayDataFolder;
  const database = heldDatabase();
  const { client } = yield* hostOfItsOwn(fixture, dataFolder, database.migrations);
  return { client, database, dataFolder };
});

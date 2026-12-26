/**
 * The Host's own id, made once for its Data Folder, under which a Client files what it
 * holds of this Host.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { HostDescription, HostId } from "./shapes.ts";

export class HostIdentity extends Context.Service<
  HostIdentity,
  { readonly describe: Effect.Effect<HostDescription> }
>()("dm-bench/core/HostIdentity") {
  static readonly layer = Layer.effect(
    HostIdentity,
    Effect.gen(function* () {
      const sql = yield* Database;
      const hostRow = SqlSchema.findOne({
        Request: Schema.Void,
        Result: Schema.Struct({ id: HostId }),
        execute: () => sql`SELECT id FROM host`,
      });
      return HostIdentity.of({
        describe: hostRow().pipe(
          Effect.map((row) => new HostDescription(row)),
          Effect.orDie,
        ),
      });
    }),
  );
}

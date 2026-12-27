import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { HarnessDescription, HostDescription, HostId } from "./shapes.ts";

/**
 * The Host's own id, made once for its Data Folder, under which a Client files what it holds
 * of this Host (ADR 0018), and the Harness it drives.
 */
export class HostIdentity extends Context.Service<
  HostIdentity,
  { readonly describe: Effect.Effect<HostDescription> }
>()("dm-bench/core/HostIdentity") {
  static readonly layer = Layer.effect(
    HostIdentity,
    Effect.gen(function* () {
      const sql = yield* Database;
      const slot = yield* HarnessSlot;
      const harness = Option.match(slot, {
        onNone: () => null,
        onSome: ({ adapter }) =>
          new HarnessDescription({
            name: adapter.name,
            installCommand: adapter.installCommand,
            signInCommand: adapter.signInCommand,
            conversationRetentionSetting: adapter.conversationRetentionSetting,
            capabilities: adapter.capabilities,
          }),
      });
      const hostRow = SqlSchema.findOne({
        Request: Schema.Void,
        Result: Schema.Struct({ id: HostId }),
        execute: () => sql`SELECT id FROM host`,
      });
      return HostIdentity.of({
        describe: hostRow().pipe(
          Effect.map((row) => new HostDescription({ id: row.id, harness })),
          Effect.orDie,
        ),
      });
    }),
  );
}

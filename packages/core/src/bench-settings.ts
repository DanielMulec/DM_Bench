/**
 * DM Bench's own settings, as the Core keeps them in the one row of its database that holds
 * them, and the subscription to them that Clients make: the settings at subscribe, then again
 * after every change. They are the same for every Client; no device keeps a copy that could
 * differ (ADR 0005).
 */
import { Context, Effect, Layer, PubSub, Schema, Semaphore, Stream } from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { BenchSettings } from "./shapes.ts";
import type { BenchSettingsChange } from "./shapes.ts";

const SettingsInDatabase = Schema.Struct({ notifications: Schema.Literals([0, 1]) });

export class BenchSettingsStore extends Context.Service<
  BenchSettingsStore,
  {
    /** DM Bench's own settings, then again after every change of them. */
    readonly open: Stream.Stream<BenchSettings>;
    /**
     * Saves the change and tells every subscribed Client the settings after it. A change that
     * names only values the settings already have saves and tells nothing.
     */
    readonly change: (change: BenchSettingsChange) => Effect.Effect<void>;
  }
>()("dm-bench/core/BenchSettingsStore") {
  static readonly layer = Layer.effect(
    BenchSettingsStore,
    Effect.gen(function* () {
      const sql = yield* Database;
      const told = yield* PubSub.unbounded<BenchSettings>();
      // One change at a time, told in the order saved; a subscribe reads under it too.
      const lock = yield* Semaphore.make(1);

      const saved = SqlSchema.findOne({
        Request: Schema.Void,
        Result: SettingsInDatabase,
        execute: () => sql`SELECT notifications FROM bench_settings WHERE id = 1`,
      });
      const current = Effect.map(
        saved(),
        (row) => new BenchSettings({ notifications: row.notifications === 1 }),
      ).pipe(Effect.orDie);

      // Subscribed and read under the lock, so that every change told later is newer than
      // the settings read.
      const open: Stream.Stream<BenchSettings> = Stream.unwrap(
        lock.withPermit(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(told);
            const first = yield* current;
            return Stream.concat(Stream.succeed(first), Stream.fromSubscription(subscription));
          }),
        ),
      );

      // The settings are read and written under the lock, and what is told is what was saved,
      // also when whoever asked is interrupted.
      const change = (asked: BenchSettingsChange) =>
        lock.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const before = yield* current;
              const after = new BenchSettings({
                notifications: asked.notifications ?? before.notifications,
              });
              if (after.notifications === before.notifications) {
                return;
              }
              yield* Effect.orDie(
                sql`UPDATE bench_settings SET notifications = ${after.notifications ? 1 : 0}
                    WHERE id = 1`,
              );
              yield* PubSub.publish(told, after);
            }),
          ),
        );

      return BenchSettingsStore.of({ open, change });
    }),
  );
}

/**
 * What each Session is set to, as the Core keeps it with the Session in its database: its
 * Permission Mode and whether Plan is on. A Client gets it together with what the Harness
 * Adapter declares, as a stream of its own beside the Session Record, told again after each
 * change. It is no part of the Session Record and no change of it.
 */
import { Context, Effect, Layer, Option, PubSub, Schema, Semaphore, Stream } from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { HarnessSlot } from "./harness-slot.ts";
import {
  HarnessDeclarations,
  PermissionMode,
  SessionId,
  SessionNotFound,
  SessionSettings,
  SettingsOfSession,
} from "./shapes.ts";

const SettingsRow = Schema.Struct({
  permission_mode: PermissionMode,
  plan: Schema.Int,
});

interface Published {
  readonly sessionId: SessionId;
  readonly settings: SessionSettings;
}

export class Settings extends Context.Service<
  Settings,
  {
    /** What the Harness Adapter declares; nothing when no Harness Adapter is there. */
    readonly declared: HarnessDeclarations;
    /** What the Session is set to, if there is such a Session. */
    readonly of: (sessionId: SessionId) => Effect.Effect<Option.Option<SessionSettings>>;
    /** Saves what the Session is set to and tells the Clients after the save. */
    readonly save: (sessionId: SessionId, settings: SessionSettings) => Effect.Effect<void>;
    /** What the Session is set to with what is declared, then again after every change. */
    readonly open: (sessionId: SessionId) => Stream.Stream<SettingsOfSession, SessionNotFound>;
  }
>()("dm-bench/core/Settings") {
  static readonly layer = Layer.effect(
    Settings,
    Effect.gen(function* () {
      const sql = yield* Database;
      const slot = yield* HarnessSlot;
      const published = yield* PubSub.unbounded<Published>();
      // One save at a time, told to the Clients in the order of the saves.
      const saving = yield* Semaphore.make(1);

      const declared = Option.match(slot, {
        onNone: () => new HarnessDeclarations({ permissionModes: [], plan: false }),
        onSome: ({ adapter }) =>
          new HarnessDeclarations({ permissionModes: adapter.permissionModes, plan: adapter.plan }),
      });

      const settingsRow = SqlSchema.findOneOption({
        Request: SessionId,
        Result: SettingsRow,
        execute: (id) => sql`SELECT permission_mode, plan FROM sessions WHERE id = ${id}`,
      });

      const of = (sessionId: SessionId) =>
        settingsRow(sessionId).pipe(
          Effect.map(
            Option.map(
              (row) =>
                new SessionSettings({ permissionMode: row.permission_mode, plan: row.plan === 1 }),
            ),
          ),
          Effect.orDie,
        );

      // A change that is saved is also told, also when the saver is interrupted.
      const save = (sessionId: SessionId, settings: SessionSettings) =>
        saving.withPermit(
          sql`UPDATE sessions SET permission_mode = ${settings.permissionMode},
                plan = ${settings.plan ? 1 : 0}
              WHERE id = ${sessionId}`.pipe(
            Effect.andThen(PubSub.publish(published, { sessionId, settings })),
            Effect.asVoid,
            Effect.orDie,
            Effect.uninterruptible,
          ),
        );

      // Subscribed and read under the permit of the saves, so that no save falls between the
      // two and none is told twice.
      const open = (sessionId: SessionId): Stream.Stream<SettingsOfSession, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const [subscription, first] = yield* saving.withPermit(
              Effect.all([PubSub.subscribe(published), of(sessionId)]),
            );
            if (Option.isNone(first)) {
              return yield* new SessionNotFound({ sessionId });
            }
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter((entry) => entry.sessionId === sessionId),
              Stream.map((entry) => entry.settings),
            );
            return Stream.concat(Stream.succeed(first.value), later).pipe(
              Stream.map((settings) => new SettingsOfSession({ settings, declared })),
            );
          }),
        );

      return Settings.of({ declared, of, save, open });
    }),
  );
}

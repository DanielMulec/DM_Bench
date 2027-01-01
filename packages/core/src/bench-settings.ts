import { Context, Effect, Layer, PubSub, Schema, Semaphore, Stream } from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import { BenchSettings, EnterWhileTurnRuns, IdleTime } from "./shapes.ts";
import type { BenchSettingsChange } from "./shapes.ts";

const SettingsInDatabase = Schema.Struct({
  notifications: Schema.Literals([0, 1]),
  project_trust: Schema.Literals([0, 1]),
  idle_minutes: IdleTime,
  enter_while_turn_runs: EnterWhileTurnRuns,
  continue_cut_turns: Schema.Literals([0, 1]),
  login_shell_environment: Schema.Literals([0, 1]),
});

const asColumn = (value: boolean | undefined) => (value === undefined ? undefined : value ? 1 : 0);

const columnsNamed = (asked: BenchSettingsChange) =>
  Object.fromEntries(
    Object.entries({
      notifications: asColumn(asked.notifications),
      project_trust: asColumn(asked.projectTrust),
      idle_minutes: asked.idleTime,
      enter_while_turn_runs: asked.enterWhileTurnRuns,
      continue_cut_turns: asColumn(asked.continueCutTurns),
      login_shell_environment: asColumn(asked.loginShellEnvironment),
    }).filter(([, value]) => value !== undefined),
  );

export class BenchSettingsStore extends Context.Service<
  BenchSettingsStore,
  {
    /**
     * DM Bench's own settings, then again after every change of them; no change falls between
     * the settings first read and the later ones.
     */
    readonly open: Stream.Stream<BenchSettings>;
    /** DM Bench's own settings as saved at this moment. */
    readonly current: Effect.Effect<BenchSettings>;
    /**
     * Saves the change, with `keep` in its transaction, and tells every subscribed Client, one change
     * at a time in the order saved, also when whoever asked is interrupted; one that changes no value
     * saves and tells nothing. Gives the settings as they were before it.
     */
    readonly change: (
      change: BenchSettingsChange,
      keep?: Effect.Effect<void>,
    ) => Effect.Effect<BenchSettings>;
  }
>()("dm-bench/core/BenchSettingsStore") {
  static readonly layer = Layer.effect(
    BenchSettingsStore,
    Effect.gen(function* () {
      const sql = yield* Database;
      const told = yield* PubSub.unbounded<BenchSettings>();
      const lock = yield* Semaphore.make(1);

      const saved = SqlSchema.findOne({
        Request: Schema.Void,
        Result: SettingsInDatabase,
        execute: () =>
          sql`SELECT notifications, project_trust, idle_minutes, enter_while_turn_runs,
                continue_cut_turns, login_shell_environment
              FROM bench_settings WHERE id = 1`,
      });
      const current = Effect.map(
        saved(),
        (row) =>
          new BenchSettings({
            notifications: row.notifications === 1,
            projectTrust: row.project_trust === 1,
            idleTime: row.idle_minutes,
            enterWhileTurnRuns: row.enter_while_turn_runs,
            continueCutTurns: row.continue_cut_turns === 1,
            loginShellEnvironment: row.login_shell_environment === 1,
          }),
      ).pipe(Effect.orDie);

      const open: Stream.Stream<BenchSettings> = Stream.unwrap(
        lock.withPermit(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(told);
            const first = yield* current;
            return Stream.concat(Stream.succeed(first), Stream.fromSubscription(subscription));
          }),
        ),
      );

      const change = (asked: BenchSettingsChange, keep = Effect.void) =>
        lock.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const before = yield* current;
              const after = new BenchSettings({
                notifications: asked.notifications ?? before.notifications,
                projectTrust: asked.projectTrust ?? before.projectTrust,
                idleTime: asked.idleTime === undefined ? before.idleTime : asked.idleTime,
                enterWhileTurnRuns: asked.enterWhileTurnRuns ?? before.enterWhileTurnRuns,
                continueCutTurns: asked.continueCutTurns ?? before.continueCutTurns,
                loginShellEnvironment: asked.loginShellEnvironment ?? before.loginShellEnvironment,
              });
              if (
                after.notifications === before.notifications &&
                after.projectTrust === before.projectTrust &&
                after.idleTime === before.idleTime &&
                after.enterWhileTurnRuns === before.enterWhileTurnRuns &&
                after.continueCutTurns === before.continueCutTurns &&
                after.loginShellEnvironment === before.loginShellEnvironment
              ) {
                return before;
              }
              const saves = sql`
                UPDATE bench_settings SET ${sql.update(columnsNamed(asked))} WHERE id = 1`;
              yield* Effect.orDie(sql.withTransaction(Effect.andThen(saves, keep)));
              yield* PubSub.publish(told, after);
              return before;
            }),
          ),
        );

      return BenchSettingsStore.of({ open, current, change });
    }),
  );
}

/**
 * What each Session is set to, as the Core keeps it with the Session in its database: its
 * Permission Mode, whether Plan is on, and its picks of the Harness Options, filed under the
 * Harness Adapter whose options they are. A Client gets it together with what the Harness
 * Adapter declares, as a stream of its own beside the Session Record, told again after each
 * change of either. It is no part of the Session Record and no change of it.
 *
 * What the Harness can be set to is asked of the Harness Adapter once in the Host's run, when
 * a Client first opens a Session's settings, and kept for the run; the answer each Turn brings
 * replaces it. A deleted Session's stream ends with "not found".
 */
import {
  Context,
  Effect,
  FiberSet,
  Layer,
  Option,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { SqlSchema } from "effect/sql";

import { Database } from "./database/database.ts";
import type { OptionsAnswer } from "./harness-contract.ts";
import { HarnessSlot } from "./harness-slot.ts";
import {
  HarnessDeclarations,
  PermissionMode,
  SessionId,
  SessionNotFound,
  SessionSettings,
  SettingsOfSession,
} from "./shapes.ts";
import type { OptionPicks } from "./shapes.ts";

const SettingsRow = Schema.Struct({
  permission_mode: PermissionMode,
  plan: Schema.Int,
});

const PickRow = Schema.Struct({ option: Schema.String, value: Schema.String });

/**
 * A save of a Session's settings, a new answer of the Harness, which every Session shows, or
 * that a Session was deleted.
 */
type Published =
  | { readonly _tag: "Saved"; readonly sessionId: SessionId; readonly settings: SessionSettings }
  | { readonly _tag: "Answered" }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

/**
 * The picks without those that the declarations for them no longer offer, and the
 * declarations for what is left. A pick left out can change what is declared, as the Model
 * decides the thinking levels, so it is settled again until nothing more falls out.
 */
const settledPicks = (
  picks: OptionPicks,
  answer: OptionsAnswer,
): { readonly picks: OptionPicks; readonly declared: ReturnType<OptionsAnswer["declare"]> } => {
  let current = picks;
  for (;;) {
    const declared = answer.declare(current);
    const kept = Object.fromEntries(
      Object.entries(current).filter(([option, value]) =>
        declared.options.some(
          (offered) => offered.id === option && offered.values.some(({ id }) => id === value),
        ),
      ),
    );
    if (Object.keys(kept).length === Object.keys(current).length) {
      return { picks: current, declared };
    }
    current = kept;
  }
};

/**
 * What is declared with the answer of the Harness kept at one moment, for any picks; with no
 * answer kept, no Harness Option is declared.
 */
export interface Declarations {
  /** What the Harness Adapter declares for these picks as they are. */
  readonly declaredFor: (picks: OptionPicks) => HarnessDeclarations;
  /**
   * The settings with each pick that is no longer declared back on Default and a Permission
   * Mode the Harness cannot run with the picks left replaced by one it can, with what is
   * declared for them. With no answer of the Harness kept, they stay as saved.
   */
  readonly settle: (settings: SessionSettings) => SettingsOfSession;
}

/**
 * The Permission Mode, unless the declarations list it as one the Harness cannot run with the
 * picks: then the first of DM Bench's Permission Modes, which run from the one that asks the
 * most to the one that asks the least, that is declared and that it can run. With none such,
 * the Permission Mode as it is.
 */
const runnableMode = (mode: PermissionMode, declared: HarnessDeclarations): PermissionMode =>
  declared.unsupportedModes.includes(mode)
    ? (PermissionMode.literals.find(
        (fallback) =>
          declared.permissionModes.includes(fallback) &&
          !declared.unsupportedModes.includes(fallback),
      ) ?? mode)
    : mode;

// What the Harness Adapter declares of itself, its Permission Modes and Plan, with what the
// answer kept declares.
const declarationsOf = (
  fixed: Pick<HarnessDeclarations, "permissionModes" | "plan">,
  kept: Option.Option<OptionsAnswer>,
): Declarations => {
  if (Option.isNone(kept)) {
    const declared = new HarnessDeclarations(fixed);
    return {
      declaredFor: () => declared,
      settle: (settings) => new SettingsOfSession({ settings, declared }),
    };
  }
  const answer = kept.value;
  return {
    declaredFor: (picks) => new HarnessDeclarations({ ...fixed, ...answer.declare(picks) }),
    settle: (settings) => {
      const settled = settledPicks(settings.picks, answer);
      const declared = new HarnessDeclarations({ ...fixed, ...settled.declared });
      return new SettingsOfSession({
        settings: new SessionSettings({
          permissionMode: runnableMode(settings.permissionMode, declared),
          plan: settings.plan,
          picks: settled.picks,
        }),
        declared,
      });
    },
  };
};

export class Settings extends Context.Service<
  Settings,
  {
    /** What the Session is set to, as saved, if there is such a Session. */
    readonly of: (sessionId: SessionId) => Effect.Effect<Option.Option<SessionSettings>>;
    /**
     * What is declared with the answer of the Harness kept now; a check and a save that use
     * one of these agree on what was declared.
     */
    readonly declarations: Effect.Effect<Declarations>;
    /**
     * Saves what the Session is set to and tells the Clients after the save; a Session that is
     * gone takes nothing.
     */
    readonly save: (sessionId: SessionId, settings: SessionSettings) => Effect.Effect<void>;
    /**
     * What the Session is set to with what is declared, then again after every change of
     * either, until `gone` ends it with "not found". Opening it asks the Harness what it can be
     * set to, once in the Host's run.
     */
    readonly open: (sessionId: SessionId) => Stream.Stream<SettingsOfSession, SessionNotFound>;
    /** Ends the streams of a Session that was deleted, once it is gone from the database. */
    readonly gone: (sessionId: SessionId) => Effect.Effect<void>;
    /** Keeps the answer of the Harness that a Turn brought, in place of the one kept. */
    readonly answered: (answer: OptionsAnswer) => Effect.Effect<void>;
  }
>()("dm-bench/core/Settings") {
  static readonly layer = Layer.effect(
    Settings,
    Effect.gen(function* () {
      const sql = yield* Database;
      const slot = yield* HarnessSlot;
      const published = yield* PubSub.unbounded<Published>();
      // One save at a time, told to the Clients in the order of the saves; a new answer of
      // the Harness is told in that order too.
      const saving = yield* Semaphore.make(1);
      // The Harness's answer to what it can be set to, kept for the Host's run.
      const kept = yield* Ref.make<Option.Option<OptionsAnswer>>(Option.none());
      // The asking runs in the Host's scope, so that the Host's stop ends it.
      const asking = yield* FiberSet.make<void>();
      let asked = false;
      const harness = Option.map(slot, ({ id }) => id);

      const fixed = Option.match(slot, {
        onNone: () => ({ permissionModes: [], plan: false }),
        onSome: ({ adapter }) => ({ permissionModes: adapter.permissionModes, plan: adapter.plan }),
      });

      const settingsRow = SqlSchema.findOneOption({
        Request: SessionId,
        Result: SettingsRow,
        execute: (id) => sql`SELECT permission_mode, plan FROM sessions WHERE id = ${id}`,
      });

      const pickRows = SqlSchema.findAll({
        Request: Schema.Struct({ sessionId: SessionId, harness: Schema.String }),
        Result: PickRow,
        execute: (request) =>
          sql`SELECT option, value FROM harness_option_picks
              WHERE session_id = ${request.sessionId} AND harness = ${request.harness}`,
      });

      const picksOf = (sessionId: SessionId) =>
        Option.match(harness, {
          onNone: () => Effect.succeed<OptionPicks>({}),
          onSome: (id) =>
            Effect.map(pickRows({ sessionId, harness: id }), (rows) =>
              Object.fromEntries(rows.map(({ option, value }) => [option, value])),
            ),
        });

      // The settings and the picks are read in one transaction, so that a delete never falls
      // between the two.
      const of = (sessionId: SessionId) =>
        Effect.gen(function* () {
          const row = yield* settingsRow(sessionId);
          if (Option.isNone(row)) {
            return Option.none();
          }
          const picks = yield* picksOf(sessionId);
          return Option.some(
            new SessionSettings({
              permissionMode: row.value.permission_mode,
              plan: row.value.plan === 1,
              picks,
            }),
          );
        }).pipe(sql.withTransaction, Effect.orDie);

      const declarations = Effect.map(Ref.get(kept), (answer) => declarationsOf(fixed, answer));

      // The picks are replaced whole, under the Harness Adapter whose options they are.
      const writePicks = (sessionId: SessionId, picks: OptionPicks) =>
        Option.match(harness, {
          onNone: () => Effect.void,
          onSome: (id) =>
            Effect.andThen(
              sql`DELETE FROM harness_option_picks WHERE session_id = ${sessionId} AND harness = ${id}`,
              Effect.forEach(
                Object.entries(picks),
                ([option, value]) =>
                  sql`INSERT INTO harness_option_picks (session_id, harness, option, value)
                      VALUES (${sessionId}, ${id}, ${option}, ${value})`,
                { discard: true },
              ),
            ),
        });

      // A change that is saved is also told, also when the saver is interrupted. A Session
      // that is gone gets no picks, which would name it.
      const save = (sessionId: SessionId, settings: SessionSettings) =>
        saving.withPermit(
          sql
            .withTransaction(
              Effect.flatMap(
                sql<{ readonly id: string }>`UPDATE sessions
                    SET permission_mode = ${settings.permissionMode}, plan = ${settings.plan ? 1 : 0}
                    WHERE id = ${sessionId} RETURNING id`,
                (saved) =>
                  saved.length === 0
                    ? Effect.succeed(false)
                    : Effect.as(writePicks(sessionId, settings.picks), true),
              ),
            )
            .pipe(
              Effect.flatMap((saved) =>
                saved
                  ? PubSub.publish(published, { _tag: "Saved", sessionId, settings })
                  : Effect.void,
              ),
              Effect.asVoid,
              Effect.orDie,
              Effect.uninterruptible,
            ),
        );

      // Told under the permit of the saves, after which no save for the Session tells anything.
      const gone = (sessionId: SessionId) =>
        saving
          .withPermit(PubSub.publish(published, { _tag: "Gone", sessionId }))
          .pipe(Effect.asVoid);

      // An answer the Harness gave replaces the one kept, and every Client is told, also when
      // the keeper is interrupted once it has the permit.
      const keep = (answer: OptionsAnswer, over: (kept: Option.Option<OptionsAnswer>) => boolean) =>
        saving.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              if (!over(yield* Ref.get(kept))) {
                return;
              }
              yield* Ref.set(kept, Option.some(answer));
              yield* PubSub.publish(published, { _tag: "Answered" });
            }),
          ),
        );

      // The asking's answer is kept only when no Turn's answer, which is newer, came first.
      const keepAsked = (answer: OptionsAnswer) => keep(answer, Option.isNone);

      // A Turn's answer replaces whatever is kept.
      const answered = (answer: OptionsAnswer) => keep(answer, () => true);

      // Asks the Harness once in the Host's run, without waiting for its answer.
      const askOnce = Effect.suspend(() => {
        if (asked || Option.isNone(slot)) {
          return Effect.void;
        }
        asked = true;
        return FiberSet.run(
          asking,
          Effect.flatMap(slot.value.adapter.askOptions, (answer) =>
            answer === null ? Effect.void : keepAsked(answer),
          ),
        ).pipe(Effect.asVoid);
      });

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
            yield* askOnce;
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter((entry) => entry._tag === "Answered" || entry.sessionId === sessionId),
              Stream.mapEffect((entry) =>
                entry._tag === "Gone"
                  ? Effect.fail(new SessionNotFound({ sessionId }))
                  : Effect.succeed(entry),
              ),
              Stream.mapAccum(
                () => first.value,
                (settings, entry) => {
                  const next = entry._tag === "Saved" ? entry.settings : settings;
                  return [next, [next]] as const;
                },
              ),
            );
            return Stream.concat(Stream.succeed(first.value), later).pipe(
              Stream.mapEffect((settings) =>
                Effect.map(declarations, (now) => now.settle(settings)),
              ),
            );
          }),
        );

      return Settings.of({ of, declarations, save, open, answered, gone });
    }),
  );
}

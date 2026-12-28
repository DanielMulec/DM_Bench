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
import type { HarnessAnswer } from "./harness-contract.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { Projects } from "./projects.ts";
import {
  HarnessDeclarations,
  PermissionMode,
  SessionId,
  SessionNotFound,
  SessionSettings,
  SettingsOfSession,
} from "./shapes.ts";
import type { OptionPicks, SlashCommand } from "./shapes.ts";

const SettingsRow = Schema.Struct({
  permission_mode: PermissionMode,
  plan: Schema.Int,
});

const PickRow = Schema.Struct({ option: Schema.String, value: Schema.String });

/**
 * A save of a Session's settings, a new declaration of the Harness in a Working Folder, which
 * every Session there shows, or that a Session was deleted.
 */
type Published =
  | { readonly _tag: "Saved"; readonly sessionId: SessionId; readonly settings: SessionSettings }
  | { readonly _tag: "Declared"; readonly folder: string; readonly kept: KeptInFolder }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

/**
 * What the Host keeps of what the Harness declared in one Working Folder: its answer, the
 * newest that a Turn there brought, or the one asked without a message before any Turn did,
 * if any; the Slash Commands it takes there, those of the answer until the Harness reports
 * that they changed; and whether a Turn there declared them, so that an answer asked without a
 * message that comes later leaves them.
 */
interface KeptInFolder {
  readonly answer: Option.Option<HarnessAnswer>;
  readonly slashCommands: ReadonlyArray<SlashCommand>;
  readonly commandsByATurn: boolean;
}

const nothingKept: KeptInFolder = {
  answer: Option.none(),
  slashCommands: [],
  commandsByATurn: false,
};

const settledPicks = (
  picks: OptionPicks,
  answer: HarnessAnswer,
): { readonly picks: OptionPicks; readonly declared: ReturnType<HarnessAnswer["declare"]> } => {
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
 * What is declared with what the Harness declared in a Working Folder, as kept at one moment,
 * for any picks; with no answer kept, no Harness Option is declared.
 */
export interface Declarations {
  /** The Slash Commands the Harness takes in the folder, in its order. */
  readonly slashCommands: ReadonlyArray<SlashCommand>;
  /** What the Harness Adapter declares for these picks as they are. */
  readonly declaredFor: (picks: OptionPicks) => HarnessDeclarations;
  /**
   * The settings with each pick that is no longer declared back on Default and a Permission
   * Mode the Harness cannot run with the picks left replaced by one it can, with what is
   * declared for them. A pick left out can change what is declared, as the Model decides the
   * thinking levels, so the picks are settled again until nothing more falls out. The
   * Permission Mode that replaces one is the first of DM Bench's Permission Modes, from the one
   * that asks the most to the one that asks the least, that is declared and that the Harness
   * can run; with none such, it stays. With no answer of the Harness kept, they stay as saved.
   */
  readonly settle: (settings: SessionSettings) => SettingsOfSession;
}

const runnableMode = (mode: PermissionMode, declared: HarnessDeclarations): PermissionMode =>
  declared.unsupportedModes.includes(mode)
    ? (PermissionMode.literals.find(
        (fallback) =>
          declared.permissionModes.includes(fallback) &&
          !declared.unsupportedModes.includes(fallback),
      ) ?? mode)
    : mode;

const declarationsOf = (
  fixed: Pick<HarnessDeclarations, "permissionModes" | "plan">,
  kept: KeptInFolder,
): Declarations => {
  const { slashCommands } = kept;
  if (Option.isNone(kept.answer)) {
    const declared = new HarnessDeclarations({ ...fixed, slashCommands });
    return {
      slashCommands,
      declaredFor: () => declared,
      settle: (settings) => new SettingsOfSession({ settings, declared }),
    };
  }
  const answer = kept.answer.value;
  const declaredWith = (options: ReturnType<HarnessAnswer["declare"]>) =>
    new HarnessDeclarations({
      ...fixed,
      options: options.options,
      unsupportedModes: options.unsupportedModes,
      slashCommands,
    });
  return {
    slashCommands,
    declaredFor: (picks) => declaredWith(answer.declare(picks)),
    settle: (settings) => {
      const settled = settledPicks(settings.picks, answer);
      const declared = declaredWith(settled.declared);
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

/**
 * What each Session is set to, as the Core keeps it with the Session in its database: its
 * Permission Mode, whether Plan is on, and its picks of the Harness Options, filed under the
 * Harness Adapter whose options they are. A Client gets it together with what the Harness
 * Adapter declares, as a stream of its own beside the Session Record, told again after each
 * change of either. It is no part of the Session Record and no change of it.
 *
 * What the Harness declares is kept per Working Folder, the folder of the Session's Project:
 * what it can be set to and the Slash Commands it takes there. It is asked of the Harness
 * Adapter once in the Host's run for each folder, when a Client first opens the settings of a
 * Session there, and kept for the run; the answer each Turn there brings replaces it, and so do
 * the Slash Commands the Harness reports changed there, and an asked answer that comes after a
 * Turn's is dropped. Saves and declarations are told one at a time, in the order they were
 * kept.
 */
export class Settings extends Context.Service<
  Settings,
  {
    /**
     * What the Session is set to, as saved, if there is such a Session; read in one
     * transaction, so that a delete never falls between its settings and its picks.
     */
    readonly of: (sessionId: SessionId) => Effect.Effect<Option.Option<SessionSettings>>;
    /**
     * What is declared in the Session's Working Folder with what the Harness declared there, as
     * kept now, and with nothing kept for a Session that is gone; a check and a save that use
     * one of these agree on what was declared.
     */
    readonly declarations: (sessionId: SessionId) => Effect.Effect<Declarations>;
    /**
     * Saves what the Session is set to, its picks replaced whole, and tells the Clients after
     * the save, also when the saver is interrupted; a Session that is gone takes nothing.
     */
    readonly save: (sessionId: SessionId, settings: SessionSettings) => Effect.Effect<void>;
    /**
     * What the Session is set to with what is declared, then again after every change of
     * either, until `gone` ends it with "not found"; no save falls between the first and the
     * later ones, and none comes twice. Opening it asks the Harness what it declares in the
     * Session's Working Folder, once in the Host's run for that folder, without waiting for the
     * answer; the Host's stop ends the asking.
     */
    readonly open: (sessionId: SessionId) => Stream.Stream<SettingsOfSession, SessionNotFound>;
    /**
     * Ends the streams of a Session that was deleted, once it is gone from the database; no
     * later save for the Session tells anything.
     */
    readonly gone: (sessionId: SessionId) => Effect.Effect<void>;
    /**
     * Keeps the answer of the Harness that a Turn in the Working Folder brought, with its Slash
     * Commands, in place of what was kept there, and tells every Client of a Session there,
     * also when the keeper is interrupted.
     */
    readonly answered: (folder: string, answer: HarnessAnswer) => Effect.Effect<void>;
    /**
     * Keeps the Slash Commands the Harness reported changed in the Working Folder, in place of
     * those kept there, and tells every Client of a Session there, also when the keeper is
     * interrupted.
     */
    readonly slashCommandsChanged: (
      folder: string,
      slashCommands: ReadonlyArray<SlashCommand>,
    ) => Effect.Effect<void>;
  }
>()("dm-bench/core/Settings") {
  static readonly layer = Layer.effect(
    Settings,
    Effect.gen(function* () {
      const sql = yield* Database;
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const published = yield* PubSub.unbounded<Published>();
      const savesInOrder = yield* Semaphore.make(1);
      const kept = yield* Ref.make<ReadonlyMap<string, KeptInFolder>>(new Map());
      const asking = yield* FiberSet.make<void>();
      const asked = new Set<string>();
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

      const folderOf = (sessionId: SessionId) =>
        Effect.map(
          projects.session(sessionId),
          Option.map(({ folder }) => folder),
        );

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

      const keptIn = (folder: Option.Option<string>) =>
        Effect.map(Ref.get(kept), (all) =>
          Option.match(folder, {
            onNone: () => nothingKept,
            onSome: (path) => all.get(path) ?? nothingKept,
          }),
        );

      const declarations = (sessionId: SessionId) =>
        Effect.map(Effect.flatMap(folderOf(sessionId), keptIn), (inFolder) =>
          declarationsOf(fixed, inFolder),
        );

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

      const save = (sessionId: SessionId, settings: SessionSettings) =>
        savesInOrder.withPermit(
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

      const gone = (sessionId: SessionId) =>
        savesInOrder
          .withPermit(PubSub.publish(published, { _tag: "Gone", sessionId }))
          .pipe(Effect.asVoid);

      const keep = (folder: string, next: (before: KeptInFolder) => KeptInFolder | undefined) =>
        savesInOrder.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const all = yield* Ref.get(kept);
              const changed = next(all.get(folder) ?? nothingKept);
              if (changed === undefined) {
                return;
              }
              yield* Ref.set(kept, new Map(all).set(folder, changed));
              yield* PubSub.publish(published, { _tag: "Declared", folder, kept: changed });
            }),
          ),
        );

      const keepAskedUnlessTurnDeclared = (folder: string, answer: HarnessAnswer) =>
        keep(folder, (before) =>
          Option.isSome(before.answer)
            ? undefined
            : {
                answer: Option.some(answer),
                slashCommands: before.commandsByATurn ? before.slashCommands : answer.slashCommands,
                commandsByATurn: before.commandsByATurn,
              },
        );

      const answered = (folder: string, answer: HarnessAnswer) =>
        keep(folder, () => ({
          answer: Option.some(answer),
          slashCommands: answer.slashCommands,
          commandsByATurn: true,
        }));

      const slashCommandsChanged = (folder: string, slashCommands: ReadonlyArray<SlashCommand>) =>
        keep(folder, (before) => ({ answer: before.answer, slashCommands, commandsByATurn: true }));

      const askOnce = (folder: string) =>
        Effect.suspend(() => {
          if (asked.has(folder) || Option.isNone(slot)) {
            return Effect.void;
          }
          asked.add(folder);
          return FiberSet.run(
            asking,
            Effect.flatMap(slot.value.adapter.askDeclarations(folder), (answer) =>
              answer === null ? Effect.void : keepAskedUnlessTurnDeclared(folder, answer),
            ),
          ).pipe(Effect.asVoid);
        });

      const open = (sessionId: SessionId): Stream.Stream<SettingsOfSession, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const [subscription, first, folder, keptFirst] = yield* savesInOrder.withPermit(
              Effect.flatMap(
                Effect.all([PubSub.subscribe(published), of(sessionId), folderOf(sessionId)]),
                ([subscribed, saved, inFolder]) =>
                  Effect.map(
                    keptIn(inFolder),
                    (now) => [subscribed, saved, inFolder, now] as const,
                  ),
              ),
            );
            if (Option.isNone(first) || Option.isNone(folder)) {
              return yield* new SessionNotFound({ sessionId });
            }
            yield* askOnce(folder.value);
            const later = Stream.fromSubscription(subscription).pipe(
              Stream.filter((entry) =>
                entry._tag === "Declared"
                  ? entry.folder === folder.value
                  : entry.sessionId === sessionId,
              ),
              Stream.mapEffect((entry) =>
                entry._tag === "Gone"
                  ? Effect.fail(new SessionNotFound({ sessionId }))
                  : Effect.succeed(entry),
              ),
              Stream.mapAccum(
                () => ({ settings: first.value, inFolder: keptFirst }),
                (now, entry) => {
                  const next =
                    entry._tag === "Saved"
                      ? { settings: entry.settings, inFolder: now.inFolder }
                      : { settings: now.settings, inFolder: entry.kept };
                  return [next, [next]] as const;
                },
              ),
            );
            return Stream.concat(
              Stream.succeed({ settings: first.value, inFolder: keptFirst }),
              later,
            ).pipe(
              Stream.map(({ inFolder, settings }) =>
                declarationsOf(fixed, inFolder).settle(settings),
              ),
            );
          }),
        );

      return Settings.of({
        of,
        declarations,
        save,
        open,
        answered,
        slashCommandsChanged,
        gone,
      });
    }),
  );
}

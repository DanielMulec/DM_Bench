import {
  Context,
  Deferred,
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
import { recordProjectTrust } from "./project-trust.ts";
import { Projects } from "./projects.ts";
import { declarationsOf, nothingKept } from "./settings/declarations.ts";
import type { Declarations, KeptInFolder } from "./settings/declarations.ts";
import {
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

const settledOf = (declared: Declarations, settings: SessionSettings, revision: number) =>
  new SettingsOfSession({ ...declared.settle(settings), revision });

/**
 * A save of a Session's settings, a new declaration of the Harness in a Working Folder, which
 * every Session there shows, or that a Session was deleted.
 */
type Published =
  | {
      readonly _tag: "Saved";
      readonly sessionId: SessionId;
      readonly settings: SessionSettings;
      readonly revision: number;
    }
  | {
      readonly _tag: "Declared";
      readonly folder: string;
      readonly kept: KeptInFolder;
      readonly revision: number;
    }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

/**
 * What each Session is set to, kept with the Session but no part of its Session Record, and what
 * the Harness declares per Working Folder: asked once a run per folder, replaced by each Turn's
 * answer there. Saves and declarations are told one at a time, in the order they were kept.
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
     * kept now, and with nothing kept for a Session that is gone.
     */
    readonly declarations: (sessionId: SessionId) => Effect.Effect<Declarations>;
    /**
     * What the Session is set to now, settled with what is declared, and the `revision` it is
     * told at, if there is such a Session; read between two saves or declarations.
     */
    readonly settledNow: (sessionId: SessionId) => Effect.Effect<Option.Option<SettingsOfSession>>;
    /**
     * The Permission Mode the Session is told to be set to now, as `settledNow` has it, with what is
     * declared at that same moment, if there is such a Session.
     */
    readonly forQueued: (sessionId: SessionId) => Effect.Effect<
      Option.Option<{
        readonly permissionMode: PermissionMode;
        readonly declarations: Declarations;
      }>
    >;
    /**
     * Waits until an answer of the Harness is kept for the Working Folder, a Turn's as well, or it
     * gave none when asked, once in the Host's run; at once where an answer is kept already.
     */
    readonly ensureDeclarations: (folder: string) => Effect.Effect<void>;
    /**
     * Saves what the Session is set to, its picks replaced whole, and tells the Clients after
     * the save, also when the saver is interrupted; a Session that is gone takes nothing.
     */
    readonly save: (sessionId: SessionId, settings: SessionSettings) => Effect.Effect<void>;
    /**
     * Saves as `save` does what `next` makes of the settings as saved and of what is declared, with
     * no save and no declaration between that and the save. `keep` runs in its transaction, and a
     * failed `next` saves nothing. Whether there is such a Session.
     */
    readonly change: <E>(
      sessionId: SessionId,
      next: (current: SessionSettings, now: Declarations) => Effect.Effect<SessionSettings, E>,
      keep: Effect.Effect<void>,
    ) => Effect.Effect<boolean, E>;
    /**
     * What the Session is set to with what is declared, then again after every change of either,
     * until `gone` ends it with "not found"; none is missed or comes twice. Opening it asks the
     * Harness, once in the Host's run per folder, without waiting; the Host's stop ends the asking.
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
      let revision = 0;
      const kept = yield* Ref.make<ReadonlyMap<string, KeptInFolder>>(new Map());
      const asking = yield* FiberSet.make<void>();
      const asked = new Map<string, Deferred.Deferred<void>>();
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

      const writeInOrder = (
        sessionId: SessionId,
        settings: SessionSettings,
        keep: Effect.Effect<void>,
      ) =>
        sql
          .withTransaction(
            Effect.flatMap(
              sql<{ readonly id: string }>`UPDATE sessions
                    SET permission_mode = ${settings.permissionMode}, plan = ${settings.plan ? 1 : 0}
                    WHERE id = ${sessionId} RETURNING id`,
              (saved) =>
                saved.length === 0
                  ? Effect.succeed(false)
                  : Effect.as(Effect.andThen(writePicks(sessionId, settings.picks), keep), true),
            ),
          )
          .pipe(
            Effect.flatMap((saved) =>
              saved
                ? Effect.suspend(() => {
                    revision += 1;
                    return PubSub.publish(published, {
                      _tag: "Saved",
                      sessionId,
                      settings,
                      revision,
                    });
                  })
                : Effect.void,
            ),
            Effect.asVoid,
            Effect.orDie,
            Effect.uninterruptible,
          );

      const save = (sessionId: SessionId, settings: SessionSettings) =>
        savesInOrder.withPermit(writeInOrder(sessionId, settings, Effect.void));

      const change = <E>(
        sessionId: SessionId,
        next: (current: SessionSettings, now: Declarations) => Effect.Effect<SessionSettings, E>,
        keep: Effect.Effect<void>,
      ) =>
        savesInOrder.withPermit(
          Effect.gen(function* () {
            const current = yield* of(sessionId);
            if (Option.isNone(current)) {
              return false;
            }
            const now = yield* declarations(sessionId);
            yield* writeInOrder(sessionId, yield* next(current.value, now), keep);
            return true;
          }),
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
              revision += 1;
              yield* PubSub.publish(published, {
                _tag: "Declared",
                folder,
                kept: changed,
                revision,
              });
              const waitedFor = asked.get(folder);
              if (waitedFor !== undefined && Option.isSome(changed.answer)) {
                yield* Deferred.succeed(waitedFor, undefined);
              }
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
          const before = asked.get(folder);
          if (before !== undefined) {
            return Effect.succeed(before);
          }
          const done = Deferred.makeUnsafe<void>();
          asked.set(folder, done);
          const ask = Option.match(slot, {
            onNone: () => Effect.void,
            onSome: ({ adapter }) =>
              recordProjectTrust(
                adapter,
                folder,
                (beside) => FiberSet.run(asking, beside),
                projects.projectTrustOn,
              ).pipe(
                Effect.andThen(() => adapter.askDeclarations(folder)),
                Effect.flatMap((answer) =>
                  answer === null ? Effect.void : keepAskedUnlessTurnDeclared(folder, answer),
                ),
              ),
          });
          return Effect.as(
            FiberSet.run(asking, Effect.ensuring(ask, Deferred.succeed(done, undefined))),
            done,
          );
        }).pipe(Effect.uninterruptible);

      const ensureDeclarations = (folder: string) =>
        savesInOrder
          .withPermit(
            Effect.flatMap(keptIn(Option.some(folder)), ({ answer }) =>
              Option.isSome(answer)
                ? Effect.succeed(Effect.void)
                : Effect.map(askOnce(folder), Deferred.await),
            ),
          )
          .pipe(Effect.flatten);

      const open = (sessionId: SessionId): Stream.Stream<SettingsOfSession, SessionNotFound> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const [subscription, first, folder, keptFirst, firstRevision] =
              yield* savesInOrder.withPermit(
                Effect.flatMap(
                  Effect.all([PubSub.subscribe(published), of(sessionId), folderOf(sessionId)]),
                  ([subscribed, saved, inFolder]) =>
                    Effect.map(
                      keptIn(inFolder),
                      (now) => [subscribed, saved, inFolder, now, revision] as const,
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
                () => ({ settings: first.value, inFolder: keptFirst, revision: firstRevision }),
                (now, entry) => {
                  const next =
                    entry._tag === "Saved"
                      ? {
                          settings: entry.settings,
                          inFolder: now.inFolder,
                          revision: entry.revision,
                        }
                      : { settings: now.settings, inFolder: entry.kept, revision: entry.revision };
                  return [next, [next]] as const;
                },
              ),
            );
            return Stream.concat(
              Stream.succeed({
                settings: first.value,
                inFolder: keptFirst,
                revision: firstRevision,
              }),
              later,
            ).pipe(
              Stream.map((told) =>
                settledOf(declarationsOf(fixed, told.inFolder), told.settings, told.revision),
              ),
            );
          }),
        );

      const settledAndDeclared = (sessionId: SessionId) =>
        savesInOrder.withPermit(
          Effect.gen(function* () {
            const saved = yield* of(sessionId);
            const declared = yield* declarations(sessionId);
            return Option.map(saved, (settings) => ({
              settled: settledOf(declared, settings, revision),
              declared,
            }));
          }),
        );

      const settledNow = (sessionId: SessionId) =>
        Effect.map(
          settledAndDeclared(sessionId),
          Option.map(({ settled }) => settled),
        );

      const forQueued = (sessionId: SessionId) =>
        Effect.map(
          settledAndDeclared(sessionId),
          Option.map(({ declared, settled }) => ({
            permissionMode: settled.settings.permissionMode,
            declarations: declared,
          })),
        );

      return Settings.of({
        of,
        declarations,
        settledNow,
        forQueued,
        ensureDeclarations,
        save,
        change,
        open,
        answered,
        slashCommandsChanged,
        gone,
      });
    }),
  );
}

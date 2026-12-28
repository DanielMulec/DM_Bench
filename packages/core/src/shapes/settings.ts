import { Effect, Schema } from "effect";

import { SlashCommand } from "./slash-commands.ts";

/**
 * DM Bench's own Permission Modes: how much a Harness may do without asking the user. Each
 * Harness Adapter turns them into its Harness's own modes; the interface names them in its
 * own words.
 */
export const PermissionMode = Schema.Literals([
  "askForApproval",
  "acceptEdits",
  "approveForMe",
  "fullAccess",
]);
export type PermissionMode = typeof PermissionMode.Type;

/** The id of the Harness Option for the Model, one of the two every Harness has. */
export const modelOption = "model";

/** The id of the Harness Option for the thinking level, one of the two every Harness has. */
export const thinkingLevelOption = "thinkingLevel";

/** A value a Harness Option can take: its id and the name the Harness gives it. */
export class OptionValue extends Schema.Class<OptionValue, { readonly brand: unique symbol }>(
  "OptionValue",
)({
  /** The Harness's own id of the value, which a Turn hands to the Harness. */
  id: Schema.String,
  /** The Harness's own name of the value, as the interface shows it. */
  name: Schema.String,
}) {}

/**
 * A setting of a Harness that its Harness Adapter declares, with its possible values in the
 * Harness's order. Beside them the interface offers Default, which hands the Harness nothing.
 */
export class HarnessOption extends Schema.Class<HarnessOption, { readonly brand: unique symbol }>(
  "HarnessOption",
)({
  /** `modelOption`, `thinkingLevelOption`, or the id of an option of the Harness's own. */
  id: Schema.String,
  /**
   * The Harness's own name of the option, when it gives one; the interface has its own words
   * for the Model and the thinking level.
   */
  name: Schema.NullOr(Schema.String),
  values: Schema.Array(OptionValue),
}) {}

/**
 * A Session's picks of Harness Options: for each option that has a pick, the id of the value
 * picked. An option without a pick is on Default.
 */
export const OptionPicks = Schema.Record(Schema.String, Schema.String);
export type OptionPicks = typeof OptionPicks.Type;

/**
 * What a Session is set to: its Permission Mode, whether Plan is on, and its picks of the
 * Harness Options of its Harness.
 */
export class SessionSettings extends Schema.Class<
  SessionSettings,
  { readonly brand: unique symbol }
>("SessionSettings")({
  permissionMode: PermissionMode,
  /** Whether Plan is on: the Harness plans first and changes nothing. */
  plan: Schema.Boolean,
  picks: OptionPicks.pipe(Schema.withConstructorDefault(Effect.succeed({}))),
}) {}

/**
 * What the Harness Adapter declares for a Session: its Permission Modes, in its order, whether
 * it has Plan, the Harness Options for the Session's picks, with the Permission Modes the
 * Harness does not report it can run with them, and the Slash Commands the Harness takes in the
 * Session's Working Folder, in the Harness's order. With no Harness Adapter, nothing is
 * declared, and no Harness Option and no Slash Command while the Harness has not said what it
 * has in that folder.
 */
export class HarnessDeclarations extends Schema.Class<
  HarnessDeclarations,
  { readonly brand: unique symbol }
>("HarnessDeclarations")({
  permissionModes: Schema.Array(PermissionMode),
  plan: Schema.Boolean,
  options: Schema.Array(HarnessOption).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
  /** Of the declared Permission Modes, those the Harness does not report it can run with the picks. */
  unsupportedModes: Schema.Array(PermissionMode).pipe(
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
  slashCommands: Schema.Array(SlashCommand).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
}) {}

/**
 * What a Client gets of what a Session is set to: the settings together with what the
 * Harness Adapter declares, sent again whenever either changes.
 */
export class SettingsOfSession extends Schema.Class<
  SettingsOfSession,
  { readonly brand: unique symbol }
>("SettingsOfSession")({
  settings: SessionSettings,
  declared: HarnessDeclarations,
}) {}

/**
 * DM Bench's own settings, which the Host keeps for every Client alike: a device keeps no
 * copy of its own that could differ (ADR 0005).
 */
export class BenchSettings extends Schema.Class<BenchSettings, { readonly brand: unique symbol }>(
  "BenchSettings",
)({
  /** Whether a Client asks for a system notification when a Turn ends or a Harness Request waits. */
  notifications: Schema.Boolean,
}) {}

/** A change of DM Bench's own settings; what it does not name stays as it is. */
export const BenchSettingsChange = Schema.Struct({
  notifications: Schema.optionalKey(Schema.Boolean),
});
export type BenchSettingsChange = typeof BenchSettingsChange.Type;

/**
 * A change of what a Session is set to; what it does not name stays as it is, unless it names
 * picks: then each pick no longer declared goes back on Default, and a Permission Mode the
 * Harness cannot run with the picks becomes the one it falls back to. A pick of null puts its
 * Harness Option back on Default.
 */
export const SettingsChange = Schema.Struct({
  permissionMode: Schema.optionalKey(PermissionMode),
  plan: Schema.optionalKey(Schema.Boolean),
  picks: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
});
export type SettingsChange = typeof SettingsChange.Type;

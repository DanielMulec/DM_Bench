import { Schema } from "effect";
import { TurnId } from "./ids.ts";
import { BackgroundTaskKind } from "./items.ts";

export class OpenedByMessage extends Schema.TaggedClass<
  OpenedByMessage,
  { readonly brand: unique symbol }
>()("OpenedByMessage", {
  /** The message with its whitespace collapsed, cut as `beginningOf` cuts it. */
  begins: Schema.String,
}) {}

/**
 * A Turn the Harness started by itself: after the kind of Background Task whose end or notice
 * opened it, or null when the Turn names no task the Host holds.
 */
export class OpenedByHarness extends Schema.TaggedClass<
  OpenedByHarness,
  { readonly brand: unique symbol }
>()("OpenedByHarness", {
  after: Schema.NullOr(BackgroundTaskKind),
}) {}

/** A Turn DM Bench started to have the Harness go on after a restart. */
export class OpenedByContinuation extends Schema.TaggedClass<
  OpenedByContinuation,
  { readonly brand: unique symbol }
>()("OpenedByContinuation", {}) {}

/** A Turn whose list of changes names at least one file. */
export class ChangedTurn extends Schema.Class<ChangedTurn, { readonly brand: unique symbol }>(
  "ChangedTurn",
)({
  id: TurnId,
  /** Its number in the Session, counted from 1 over every Turn in the order they started. */
  number: Schema.Int,
  opening: Schema.Union([OpenedByMessage, OpenedByHarness, OpenedByContinuation]),
  fileCount: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
}) {}

/**
 * The Session's Turns that changed files, in the order they started, and whether the Session's
 * newest Turn lacked a Snapshot because its Working Folder is no Git repository, or one its
 * repository ignores and tracks nothing in, which counts as none.
 */
export class ChangedTurns extends Schema.Class<ChangedTurns, { readonly brand: unique symbol }>(
  "ChangedTurns",
)({
  turns: Schema.Array(ChangedTurn),
  notARepository: Schema.Boolean,
}) {}

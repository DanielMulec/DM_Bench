import { Schema } from "effect";
import { TurnId } from "./ids.ts";
import { BackgroundTaskKind } from "./items.ts";

/** A Turn a message of the user's started, with how that message begins, cut short. */
export class OpenedByMessage extends Schema.TaggedClass<
  OpenedByMessage,
  { readonly brand: unique symbol }
>()("OpenedByMessage", {
  /** The message with its whitespace collapsed, cut to 50 characters with an ellipsis. */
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

/** A Turn whose list of changes names at least one file, with the totals over its changed files. */
export class ChangedTurn extends Schema.Class<ChangedTurn, { readonly brand: unique symbol }>(
  "ChangedTurn",
)({
  id: TurnId,
  /** Its number in the Session, counted from 1 over every Turn in the order they started. */
  number: Schema.Int,
  /** What started it: a message of the user's, or the Harness by itself. */
  opening: Schema.Union([OpenedByMessage, OpenedByHarness]),
  fileCount: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
}) {}

/**
 * The Session's Turns that changed files, in the order they started, and whether the Session's
 * newest Turn lacked a Snapshot because its Working Folder is no Git repository.
 */
export class ChangedTurns extends Schema.Class<ChangedTurns, { readonly brand: unique symbol }>(
  "ChangedTurns",
)({
  turns: Schema.Array(ChangedTurn),
  notARepository: Schema.Boolean,
}) {}

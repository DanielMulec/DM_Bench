import { Schema } from "effect";

const whyNoSnapshot = Schema.Literals(["notARepository", "gitMissing", "failed"]);

/** A Snapshot DM Bench captured: the commit in the Project's Git repository that holds it. */
export class SnapshotTaken extends Schema.TaggedClass<
  SnapshotTaken,
  { readonly brand: unique symbol }
>()("SnapshotTaken", {
  commit: Schema.String,
}) {}

/** A Snapshot DM Bench did not capture, and why. */
export class NoSnapshot extends Schema.TaggedClass<NoSnapshot, { readonly brand: unique symbol }>()(
  "NoSnapshot",
  {
    /**
     * Why: the Working Folder is no Git repository, no `git` was found on the Host machine, or
     * the capture failed, which the log tells.
     */
    reason: whyNoSnapshot,
  },
) {}

/** What a capture came to: a Snapshot, or why there is none. */
export const SnapshotOutcome = Schema.Union([SnapshotTaken, NoSnapshot]);
export type SnapshotOutcome = typeof SnapshotOutcome.Type;

/**
 * A Turn's two Snapshots: the one before its message was handed to the Harness, and the one
 * after its end was saved, null until it is captured and for a Turn that had none before.
 */
export class TurnSnapshots extends Schema.Class<TurnSnapshots, { readonly brand: unique symbol }>(
  "TurnSnapshots",
)({
  before: SnapshotOutcome,
  after: Schema.NullOr(SnapshotOutcome),
}) {}

/** How a Turn changed a file: it made it, it removed it, or it changed what it holds. */
export const FileChangeKind = Schema.Literals(["new", "deleted", "changed"]);
export type FileChangeKind = typeof FileChangeKind.Type;

export class LinesChanged extends Schema.Class<LinesChanged, { readonly brand: unique symbol }>(
  "LinesChanged",
)({
  added: Schema.Int,
  removed: Schema.Int,
}) {}

/** One file a Turn changed, by its path from the Working Folder on, as Git holds it. */
export class ChangedFile extends Schema.Class<ChangedFile, { readonly brand: unique symbol }>(
  "ChangedFile",
)({
  path: Schema.String,
  change: FileChangeKind,
  /** The lines added and removed, or null for a binary file, which has none. */
  lines: Schema.NullOr(LinesChanged),
}) {}

/**
 * The list of a Turn's changes: the difference between its two Snapshots, each file in the
 * order of its path, with the totals over every changed file. A rename is one file deleted and
 * one new.
 */
export class TurnChanges extends Schema.Class<TurnChanges, { readonly brand: unique symbol }>(
  "TurnChanges",
)({
  files: Schema.Array(ChangedFile),
  fileCount: Schema.Int,
  added: Schema.Int,
  removed: Schema.Int,
}) {}

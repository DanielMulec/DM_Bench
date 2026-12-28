import { Schema } from "effect";
import { TurnId } from "./ids.ts";
import { ChangeHunk } from "./requests.ts";

const whyNoSnapshot = Schema.Literals([
  "notARepository",
  "gitMissing",
  "failed",
  "timedOut",
  "paused",
]);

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
     * Why: the Working Folder is no Git repository, no `git` was found on the Host machine, the
     * capture failed, which the log tells, a first Snapshot was not captured within 5 seconds,
     * or none was tried, as the folder's last two timed out.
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

const FileLinesHeld = Schema.Literals(["whole", "cut", "leftOut", "binary", "unread"]);

/** The lines of one file a Turn changed, as runs of lines with their line numbers. */
export class FileLines extends Schema.Class<FileLines, { readonly brand: unique symbol }>(
  "FileLines",
)({
  path: Schema.String,
  hunks: Schema.Array(ChangeHunk),
  /**
   * How much of the file's lines the answer holds: all of them; the first of them, as the
   * Host cut the file at its limit; none, as they did not fit the answer; none, as the file is
   * binary; or none, as Git did not give them in a form the Host could read, which the log
   * tells.
   */
  held: FileLinesHeld,
}) {}

/**
 * The list of a Turn's changes as saved, with the lines of each file it holds, in the list's
 * order.
 */
export class TurnChangeLines extends Schema.Class<
  TurnChangeLines,
  { readonly brand: unique symbol }
>("TurnChangeLines")({
  changes: TurnChanges,
  files: Schema.Array(FileLines),
}) {}

/**
 * The changes of a Turn are no longer available: its Snapshots are gone from the repository,
 * the Turn had none, or the Host does not hold the Turn.
 */
export class ChangesUnavailable extends Schema.TaggedError<
  ChangesUnavailable,
  { readonly brand: unique symbol }
>()("ChangesUnavailable", {
  turnId: TurnId,
}) {}

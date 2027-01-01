import { Schema } from "effect";
import { TurnId } from "./ids.ts";
import { ChangeHunk } from "./requests.ts";

const whyNoSnapshot = Schema.Literals([
  "notARepository",
  "nothingTracked",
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
     * Why: the Working Folder is no Git repository, or its repository ignores it and tracks nothing in
     * it; no `git` was found on the Host machine; the capture failed, which the log tells; a first one
     * was not captured within 5 seconds; or none was tried, as the folder's last two timed out.
     */
    reason: whyNoSnapshot,
  },
) {}

export const SnapshotOutcome = Schema.Union([SnapshotTaken, NoSnapshot]);
export type SnapshotOutcome = typeof SnapshotOutcome.Type;

/**
 * A Turn's two Snapshots: the one before its message was handed to the Harness, which is the one after
 * the Session's Turn before in the same Working Folder where that was taken and a ref still held it,
 * and the one after its end was saved, null until it is captured and for a Turn that had none before.
 */
export class TurnSnapshots extends Schema.Class<TurnSnapshots, { readonly brand: unique symbol }>(
  "TurnSnapshots",
)({
  before: SnapshotOutcome,
  after: Schema.NullOr(SnapshotOutcome),
}) {}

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
 * The list of a Turn's changes: the difference between its two Snapshots without the files only Git
 * brought in, as by a pull, and from the last branch it changed to on, each file in the order of its
 * path, with the totals over every file of the list. A rename is one file deleted and one new.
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

export class FileLines extends Schema.Class<FileLines, { readonly brand: unique symbol }>(
  "FileLines",
)({
  path: Schema.String,
  hunks: Schema.Array(ChangeHunk),
  /**
   * How much of the file's lines the answer holds: `cut` as the Host cut the file at its limit,
   * `leftOut` as they did not fit the answer, `unread` as Git did not give them in a form the
   * Host could read, which the log tells.
   */
  held: FileLinesHeld,
}) {}

/**
 * The list of a Turn's changes, worked out again by the rule of the saved one, with the lines of
 * each file it holds, in the list's order.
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
 * the Turn had none, Git fails to tell what differs between them, or the Host does not hold the Turn.
 */
export class ChangesUnavailable extends Schema.TaggedError<
  ChangesUnavailable,
  { readonly brand: unique symbol }
>()("ChangesUnavailable", {
  turnId: TurnId,
}) {}

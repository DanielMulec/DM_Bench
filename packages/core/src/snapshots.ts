import { Context, Effect, Layer, Option, Semaphore } from "effect";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { ChangesUnavailable, NoSnapshot } from "./shapes.ts";
import type {
  ChangedFile,
  SessionId,
  SnapshotOutcome,
  SnapshotTaken,
  TurnChangeLines,
  TurnChanges,
  TurnId,
} from "./shapes.ts";
import { capture, changesBetween, refOf } from "./snapshots/capture.ts";
import type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";
import { git } from "./snapshots/git.ts";
import { linesBetween } from "./snapshots/lines.ts";

export type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";

const snapshotIndexFolder = "snapshot-indexes";

const physicalPathOf = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

const listBetween = (folder: string, before: SnapshotTaken, after: SnapshotTaken) =>
  changesBetween(folder, before, after).pipe(
    Effect.asSome,
    Effect.catchTag("GitFailed", (failed) =>
      Effect.as(
        Effect.logWarning("The list of a Turn's changes could not be made.", failed),
        Option.none(),
      ),
    ),
  );

/** A Turn of a Session in a Working Folder, whose two Snapshots a list of changes was made of. */
export interface TurnOfFolder {
  readonly folder: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly before: SnapshotTaken;
  readonly after: SnapshotTaken;
}

// The objects of a Snapshot whose ref is gone stay until Git's own cleanup
// (https://git-scm.com/docs/git-gc); the Snapshot counts as gone with its ref (#63).
const stillThere = (turn: TurnOfFolder, side: TurnSide) => {
  const args = ["rev-parse", "--verify", "--quiet", `${refOf({ ...turn, side })}^{commit}`];
  return git(turn.folder, args).pipe(
    Effect.map((printed) => printed.trim() === turn[side].commit),
    Effect.orElseSucceed(() => false),
  );
};

const linesOfTurn = (turn: TurnOfFolder, files: ReadonlyArray<ChangedFile>) =>
  Effect.gen(function* () {
    const unavailable = new ChangesUnavailable({ turnId: turn.turnId });
    if (!(yield* stillThere(turn, "before")) || !(yield* stillThere(turn, "after"))) {
      return yield* unavailable;
    }
    return yield* linesBetween(turn.folder, turn.before, turn.after, files);
  });

/**
 * The Snapshots of Working Folders, kept in each Project's own Git repository (ADR 0033).
 * Captures in one folder run one at a time. What fails goes to the log, and nothing of it is
 * an error of the caller's.
 */
export class Snapshots extends Context.Service<
  Snapshots,
  {
    /** Captures the Working Folder now, or tells why there is no Snapshot of it. */
    readonly capture: (place: SnapshotPlace) => Effect.Effect<SnapshotOutcome>;
    /** The list of changes from one Snapshot to the other, none when Git could not tell it. */
    readonly changesBetween: (
      folder: string,
      before: SnapshotTaken,
      after: SnapshotTaken,
    ) => Effect.Effect<Option.Option<TurnChanges>>;
    /**
     * The lines of each of the files from the Turn's Snapshot before to the one after, or that
     * they are no longer available, as the Turn's refs are gone.
     */
    readonly linesOf: (
      turn: TurnOfFolder,
      files: ReadonlyArray<ChangedFile>,
    ) => Effect.Effect<TurnChangeLines, ChangesUnavailable>;
  }
>()("dm-bench/core/Snapshots") {
  static readonly layer = (dataFolder: string) =>
    Layer.effect(
      Snapshots,
      Effect.sync(() => {
        const indexFolder = join(resolve(dataFolder), snapshotIndexFolder);
        const inOrder = new Map<string, Semaphore.Semaphore>();
        const permitFor = (folder: string) => {
          const physical = physicalPathOf(folder);
          const known = inOrder.get(physical);
          if (known !== undefined) {
            return known;
          }
          const made = Semaphore.makeUnsafe(1);
          inOrder.set(physical, made);
          return made;
        };

        const captureOne = (place: SnapshotPlace): Effect.Effect<SnapshotOutcome> =>
          permitFor(place.folder).withPermit(
            capture(place, indexFolder).pipe(
              Effect.catchTags({
                NotARepository: (outside) =>
                  Effect.as(
                    Effect.logDebug("No Snapshot: the folder is no Git repository.", outside),
                    new NoSnapshot({ reason: "notARepository" }),
                  ),
                GitFailed: (failed) =>
                  Effect.as(
                    Effect.logWarning("A Snapshot could not be captured.", failed),
                    new NoSnapshot({ reason: failed.missing ? "gitMissing" : "failed" }),
                  ),
                IndexFileFailed: (failed) =>
                  Effect.as(
                    Effect.logWarning("A Snapshot could not be captured.", failed),
                    new NoSnapshot({ reason: "failed" }),
                  ),
              }),
            ),
          );

        return Snapshots.of({
          capture: captureOne,
          changesBetween: listBetween,
          linesOf: linesOfTurn,
        });
      }),
    );
}

import { Context, Effect, Layer, Option, Semaphore } from "effect";
import { join } from "node:path";

import { NoSnapshot } from "./shapes.ts";
import type { SnapshotOutcome, SnapshotTaken, TurnChanges } from "./shapes.ts";
import { capture, changesBetween } from "./snapshots/capture.ts";
import type { SnapshotPlace } from "./snapshots/capture.ts";

export type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";

const snapshotIndexFolder = "snapshot-indexes";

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
  }
>()("dm-bench/core/Snapshots") {
  static readonly layer = (dataFolder: string) =>
    Layer.effect(
      Snapshots,
      Effect.sync(() => {
        const indexFolder = join(dataFolder, snapshotIndexFolder);
        const inOrder = new Map<string, Semaphore.Semaphore>();
        const permitFor = (folder: string) => {
          const known = inOrder.get(folder);
          if (known !== undefined) {
            return known;
          }
          const made = Semaphore.makeUnsafe(1);
          inOrder.set(folder, made);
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
              }),
            ),
          );

        return Snapshots.of({ capture: captureOne, changesBetween: listBetween });
      }),
    );
}

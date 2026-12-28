import { Context, Effect, Layer, Option } from "effect";
import { join, resolve } from "node:path";

import { ChangesUnavailable } from "./shapes.ts";
import type {
  ChangedFile,
  SessionId,
  SnapshotOutcome,
  SnapshotTaken,
  TurnChangeLines,
  TurnChanges,
  TurnId,
} from "./shapes.ts";
import { refOf } from "./snapshots/capture.ts";
import type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";
import { makeCaptures } from "./snapshots/captures.ts";
import { git } from "./snapshots/git.ts";
import { linesBetween } from "./snapshots/lines.ts";
import { changesBetween } from "./snapshots/list.ts";

export type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";

const snapshotIndexFolder = "snapshot-indexes";

/** Whether a Turn's second Snapshot is worth capturing after its first came to `before`. */
export const secondIsWorthTrying = (
  before: SnapshotOutcome | null | undefined,
): before is SnapshotOutcome =>
  before !== null &&
  before !== undefined &&
  (before._tag === "SnapshotTaken" || before.reason === "failed");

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
    /**
     * Captures the Working Folder now, or tells why there is no Snapshot of it; none when
     * `wanted`, asked under the folder's permit once the capture is done, no longer holds, as
     * for a Turn whose Session was deleted, since a removal of refs takes that permit too. A
     * capture begins once `after` is done, and runs a minute at most from the moment it is asked
     * for, its wait for `after` and for the permit among it; a ref it was writing when it ran
     * out is removed again. A first Snapshot, of a Turn's side before, is waited for 5 seconds
     * at most, `after` among them; one not done by then goes on in the background, so that its
     * objects are there for the next, and keeps no ref, and the Turn has none. After two such timeouts in a row in one
     * folder, no first Snapshot is tried there for 5 minutes, and then one.
     */
    readonly capture: (
      place: SnapshotPlace,
      wanted: Effect.Effect<boolean>,
      after?: Effect.Effect<void>,
    ) => Effect.Effect<Option.Option<SnapshotOutcome>>;
    /**
     * Removes the refs of the Session's Snapshots from the folder's repository, found as Git
     * finds it, also once the folder itself is gone, after the captures in the folder that run
     * or wait, within a minute; one that fails goes to the log.
     */
    readonly removeSnapshotsOf: (folder: string, sessionId: SessionId) => Effect.Effect<void>;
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
      Effect.map(Effect.scope, (background) => {
        const { capture, removeSnapshotsOf } = makeCaptures(
          join(resolve(dataFolder), snapshotIndexFolder),
          background,
        );
        return Snapshots.of({
          capture,
          removeSnapshotsOf,
          changesBetween: listBetween,
          linesOf: linesOfTurn,
        });
      }),
    );
}

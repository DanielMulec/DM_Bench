import { Context, Effect, Layer, Option } from "effect";
import { join, resolve } from "node:path";

import { ChangesUnavailable } from "./shapes.ts";
import type {
  SessionId,
  SnapshotOutcome,
  SnapshotTaken,
  TurnChangeLines,
  TurnChanges,
  TurnId,
} from "./shapes.ts";
import { startOfTurn } from "./snapshots/branch-changes.ts";
import { pathsNotBroughtIn } from "./snapshots/brought-in.ts";
import { isHeldByARef } from "./snapshots/capture.ts";
import type { PlaceOfTurn } from "./snapshots/capture.ts";
import { earlierHeld, makeCaptures } from "./snapshots/captures.ts";
import type { SnapshotNotTaken } from "./snapshots/captures.ts";
import type { GitFailed } from "./snapshots/git.ts";
import { linesBetween, linesCountedBetween } from "./snapshots/lines.ts";
import { changesBetween, uncountedChangesBetween } from "./snapshots/list.ts";
import { folderOfItsRepository } from "./snapshots/repository.ts";

const snapshotIndexFolder = "snapshot-indexes";

export const secondIsWorthTrying = (
  before: SnapshotOutcome | null | undefined,
): before is SnapshotOutcome =>
  before !== null &&
  before !== undefined &&
  (before._tag === "SnapshotTaken" || before.reason === "failed");

export interface TurnOfFolder {
  readonly folder: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly before: SnapshotTaken;
  readonly after: SnapshotTaken;
}

// The objects of a Snapshot whose ref is gone stay until Git's own cleanup
// (https://git-scm.com/docs/git-gc); the Snapshot counts as gone with its ref (#63).
const bothStillThere = ({ after, before, ...turn }: TurnOfFolder) =>
  Effect.all([isHeldByARef(turn, before.commit), isHeldByARef(turn, after.commit)]).pipe(
    Effect.map(([first, second]) => first && second),
    Effect.orElseSucceed(() => false),
  );

const changesFrom = (
  folder: string,
  inItsRepository: string,
  start: SnapshotTaken,
  after: SnapshotTaken,
) => changesBetween(inItsRepository, start, after, pathsNotBroughtIn(folder, start, after));

const changesOfTurn = Effect.fnUntraced(function* (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
) {
  const found = Option.getOrElse(yield* folderOfItsRepository(folder), () => folder);
  const start = yield* startOfTurn(found, before, after);
  return yield* changesFrom(folder, found, start, after);
});

const linesOfTurn = (turn: TurnOfFolder) =>
  Effect.gen(function* () {
    const unavailable = new ChangesUnavailable({ turnId: turn.turnId });
    const folder = yield* Effect.orElseSucceed(folderOfItsRepository(turn.folder), Option.none);
    if (Option.isNone(folder)) {
      return yield* unavailable;
    }
    const there = { ...turn, folder: folder.value };
    if (!(yield* bothStillThere(there))) {
      return yield* unavailable;
    }
    const { after, before } = turn;
    const start = yield* startOfTurn(there.folder, before, after);
    // Recompute from Git on open rather than reading the saved list (T3 Code parity): expired reflogs,
    // moved remote-tracking refs, or a deleted folder can show extra pulled files (ADR 0033).
    const listed = yield* changesFrom(turn.folder, there.folder, start, after).pipe(
      Effect.tapError((failed) =>
        Effect.logWarning("The list of a Turn's changes could not be worked out again.", failed),
      ),
      Effect.option,
    );
    if (Option.isSome(listed)) {
      return yield* linesBetween(there.folder, start, after, listed.value);
    }
    return yield* uncountedChangesBetween(there.folder, start, after).pipe(
      Effect.flatMap((every) => linesCountedBetween(there.folder, start, after, every)),
      Effect.tapError((failed) =>
        Effect.logWarning("What a Turn changed could not be read.", failed),
      ),
      Effect.mapError(() => unavailable),
    );
  });

export class Snapshots extends Context.Service<
  Snapshots,
  {
    /**
     * `earlier`, the Snapshot after the Turn before, while a ref holds it, else null. Where that is not
     * told within 5 seconds, why the next Turn has none: a capture would hide what changed since.
     */
    readonly earlierHeld: (
      turn: PlaceOfTurn,
      earlier: SnapshotTaken,
    ) => Effect.Effect<SnapshotOutcome | null>;
    /**
     * Captures the Snapshot before a Turn, or tells why there is none; none once `wanted`, asked under
     * the folder's permit, no longer holds. A capture not done in 5 seconds goes on without a ref, for
     * a minute at most, and the Turn has none. A failure is logged.
     */
    readonly captureFirst: (
      turn: PlaceOfTurn,
      wanted: Effect.Effect<boolean>,
    ) => Effect.Effect<Option.Option<SnapshotOutcome>>;
    /**
     * As `captureFirst`, after a Turn and within a minute, with `keep` run as the Snapshot's ref stands.
     * It fails with what can go through when it is tried again, and tells why there is no Snapshot
     * where there is no Git, the folder has no repository, or its own ignores it and tracks nothing there.
     */
    readonly captureSecond: (
      turn: PlaceOfTurn,
      before: SnapshotOutcome,
      wanted: Effect.Effect<boolean>,
      keep: (taken: SnapshotTaken) => Effect.Effect<void>,
    ) => Effect.Effect<Option.Option<SnapshotOutcome>, SnapshotNotTaken>;
    /**
     * The Snapshot after a Turn whose ref stands, as a Host that ended before `keep` was done leaves
     * it, also once the folder itself is gone. It fails where that cannot be told, as in a folder no
     * access is given to. `captureSecond` neither replaces nor removes one, and fails where one is.
     */
    readonly secondStanding: (
      turn: PlaceOfTurn,
    ) => Effect.Effect<Option.Option<SnapshotTaken>, GitFailed>;
    /**
     * Removes the ref of the Snapshot before a Turn, if it stands, after the captures in the folder that
     * run or wait, within a minute.
     */
    readonly removeFirst: (turn: PlaceOfTurn) => Effect.Effect<void, GitFailed>;
    /**
     * Removes the refs of the Session's Snapshots from the folder's repository, found as Git
     * finds it, also once the folder itself is gone, after the captures in the folder that run
     * or wait, within a minute; one that fails goes to the log too.
     */
    readonly removeSnapshotsOf: (
      folder: string,
      sessionId: SessionId,
    ) => Effect.Effect<void, GitFailed>;
    /**
     * The list of changes from one Snapshot to the other without the files only Git brought in, also
     * once the folder itself is gone, and then with every file.
     */
    readonly changesBetween: (
      folder: string,
      before: SnapshotTaken,
      after: SnapshotTaken,
    ) => Effect.Effect<TurnChanges, GitFailed>;
    /**
     * The list as `changesBetween` tells it now, with the lines of each of its files. Where that
     * fails, every file, also one only Git brought in, counted from the lines read. The changes are
     * no longer available where the Turn's refs are gone or Git fails at that too.
     */
    readonly linesOf: (turn: TurnOfFolder) => Effect.Effect<TurnChangeLines, ChangesUnavailable>;
  }
>()("dm-bench/core/Snapshots") {
  static readonly layer = (dataFolder: string) =>
    Layer.effect(
      Snapshots,
      Effect.map(Effect.scope, (background) => {
        const captures = makeCaptures(join(resolve(dataFolder), snapshotIndexFolder), background);
        return Snapshots.of({
          ...captures,
          earlierHeld,
          changesBetween: changesOfTurn,
          linesOf: linesOfTurn,
        });
      }),
    );
}

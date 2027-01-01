import { Clock, Duration, Effect, Fiber, Option, Semaphore } from "effect";
import type { Scope } from "effect";

import { NoSnapshot, SnapshotTaken } from "../shapes.ts";
import type { SessionId, SnapshotOutcome } from "../shapes.ts";
import {
  commitAtRef,
  commitOf,
  dropRefAt,
  isHeldByARef,
  pointRefAt,
  removeRefsOf,
} from "./capture.ts";
import type { PlaceOfTurn, SnapshotPlace } from "./capture.ts";
import { GitFailed } from "./git.ts";
import { folderOfItsRepository, physicalPathOf, topOfRepositoryAt } from "./repository.ts";
import { makeFirstSnapshotPauses } from "./timeouts.ts";

// A Turn waits for its first Snapshot 5 seconds at most, and a capture may finish in the
// background within a minute (#63).
const firstWaitsAtMost = Duration.seconds(5);
const captureRunsAtMost = Duration.minutes(1);

type CaptureFailure = Effect.Error<ReturnType<typeof commitOf>>;

export type SnapshotNotTaken = Exclude<
  CaptureFailure,
  { readonly _tag: "NotARepository" | "NothingTracked" }
>;

const logFailure = (failure: CaptureFailure) => {
  switch (failure._tag) {
    case "NotARepository":
      return Effect.logDebug("No Snapshot: the folder is no Git repository.", failure);
    case "NothingTracked":
      return Effect.logDebug(
        "No Snapshot: Git ignores the folder and tracks nothing in it.",
        failure,
      );
    default:
      return Effect.logWarning("A Snapshot could not be captured.", failure);
  }
};

const noSnapshotFor = (failure: CaptureFailure): NoSnapshot => {
  switch (failure._tag) {
    case "NotARepository":
      return new NoSnapshot({ reason: "notARepository" });
    case "NothingTracked":
      return new NoSnapshot({ reason: "nothingTracked" });
    case "GitFailed":
      return new NoSnapshot({ reason: failure.missing ? "gitMissing" : "failed" });
    case "IndexFileFailed":
      return new NoSnapshot({ reason: "failed" });
  }
};

const outcomeOf = (failure: CaptureFailure) =>
  Effect.as(logFailure(failure), Option.some<SnapshotOutcome>(noSnapshotFor(failure)));

const ranAMinute = new GitFailed({ args: [], missing: false, code: null, stderr: "Ran a minute." });

interface Publishing {
  readonly begin: Effect.Effect<boolean>;
  readonly keep: (taken: SnapshotTaken) => Effect.Effect<boolean>;
}

const published = (place: SnapshotPlace, commit: string, publishing: Publishing) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (!(yield* publishing.begin)) {
        return Option.none<SnapshotOutcome>();
      }
      const pointing = restore(pointRefAt(place, commit));
      yield* place.side === "after"
        ? pointing
        : Effect.onError(pointing, () => Effect.ignore(dropRefAt(place, commit)));
      const taken = new SnapshotTaken({ commit });
      if (yield* publishing.keep(taken)) {
        return Option.some<SnapshotOutcome>(taken);
      }
      yield* dropRefAt(place, commit);
      return Option.none<SnapshotOutcome>();
    }),
  );

const secondStanding = Effect.fnUntraced(function* (ofTurn: PlaceOfTurn) {
  const folder = yield* folderOfItsRepository(ofTurn.folder);
  if (Option.isNone(folder)) {
    return Option.none<SnapshotTaken>();
  }
  const standing = yield* commitAtRef({ ...ofTurn, folder: folder.value, side: "after" });
  return Option.map(standing, (commit) => new SnapshotTaken({ commit }));
});

export const earlierHeld = (ofTurn: PlaceOfTurn, earlier: SnapshotTaken) =>
  isHeldByARef(ofTurn, earlier.commit).pipe(
    Effect.map((held): SnapshotOutcome | null => (held ? earlier : null)),
    Effect.catch((error) => Effect.as(logFailure(error), noSnapshotFor(error))),
    Effect.timeoutOrElse({
      duration: firstWaitsAtMost,
      orElse: () =>
        Effect.as(
          Effect.logWarning("The Snapshot after the Turn before was not looked up in time.", {
            folder: ofTurn.folder,
          }),
          new NoSnapshot({ reason: "timedOut" }),
        ),
    }),
  );

export const makeCaptures = (indexFolder: string, background: Scope.Scope) => {
  const inOrder = new Map<string, Semaphore.Semaphore>();
  const pauses = makeFirstSnapshotPauses();
  const permitFor = (physical: string) => {
    const known = inOrder.get(physical);
    if (known !== undefined) {
      return known;
    }
    const made = Semaphore.makeUnsafe(1);
    inOrder.set(physical, made);
    return made;
  };

  const captured = (
    place: SnapshotPlace,
    physical: string,
    publishing: Publishing,
    before: SnapshotTaken | null = null,
  ): Effect.Effect<Option.Option<SnapshotOutcome>, CaptureFailure> =>
    permitFor(physical)
      .withPermit(
        Effect.flatMap(commitOf(place, indexFolder, before), (commit) =>
          published(place, commit, publishing),
        ),
      )
      .pipe(
        Effect.timeoutOrElse({
          duration: captureRunsAtMost,
          orElse: () => Effect.fail(ranAMinute),
        }),
      );

  const captureFirst = Effect.fnUntraced(function* (
    ofTurn: PlaceOfTurn,
    wanted: Effect.Effect<boolean>,
  ) {
    const place: SnapshotPlace = { ...ofTurn, side: "before" };
    const physical = physicalPathOf(place.folder);
    if (!pauses.mayTry(physical, yield* Clock.currentTimeMillis)) {
      yield* Effect.logInfo("No first Snapshot tried: the folder's last ones timed out.", {
        folder: place.folder,
      });
      return Option.some<SnapshotOutcome>(new NoSnapshot({ reason: "paused" }));
    }
    let claim: "waiting" | "gaveUp" | "kept" = "waiting";
    const publishing: Publishing = {
      begin: Effect.flatMap(wanted, (still) => Effect.sync(() => still && claim === "waiting")),
      keep: () =>
        Effect.sync(() => {
          if (claim === "waiting") {
            claim = "kept";
          }
          return claim === "kept";
        }),
    };
    const givenUp = Effect.sync(() => {
      if (claim === "waiting") {
        claim = "gaveUp";
      }
      return claim === "gaveUp";
    });
    const capturing = yield* Effect.forkIn(
      Effect.catch(captured(place, physical, publishing), outcomeOf),
      background,
    );
    const waited = yield* Fiber.join(capturing).pipe(
      Effect.timeoutOption(firstWaitsAtMost),
      Effect.onInterrupt(() => Effect.asVoid(givenUp)),
    );
    if (Option.isSome(waited)) {
      pauses.finished(physical);
      return waited.value;
    }
    if (!(yield* givenUp)) {
      pauses.finished(physical);
      return yield* Fiber.join(capturing);
    }
    pauses.timedOut(physical, yield* Clock.currentTimeMillis);
    yield* Effect.logWarning("The first Snapshot was not captured in time.", {
      folder: place.folder,
    });
    return Option.some<SnapshotOutcome>(new NoSnapshot({ reason: "timedOut" }));
  });

  const captureSecond = (
    ofTurn: PlaceOfTurn,
    before: SnapshotOutcome,
    wanted: Effect.Effect<boolean>,
    keep: (taken: SnapshotTaken) => Effect.Effect<void>,
  ) =>
    captured(
      { ...ofTurn, side: "after" },
      physicalPathOf(ofTurn.folder),
      { begin: wanted, keep: (taken) => Effect.as(keep(taken), true) },
      before._tag === "SnapshotTaken" ? before : null,
    ).pipe(
      Effect.catchTag(["NotARepository", "NothingTracked"], outcomeOf),
      Effect.catchIf((failure) => noSnapshotFor(failure).reason === "gitMissing", outcomeOf),
    );

  const inTheRepositoryOf = (
    folder: string,
    remove: (top: string) => Effect.Effect<void, GitFailed>,
  ) =>
    topOfRepositoryAt(folder).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (top) =>
            permitFor(physicalPathOf(folder))
              .withPermit(remove(top))
              .pipe(
                Effect.timeoutOrElse({
                  duration: Duration.minutes(1),
                  orElse: () => Effect.fail(ranAMinute),
                }),
              ),
        }),
      ),
    );

  const removeFirst = (ofTurn: PlaceOfTurn) =>
    inTheRepositoryOf(ofTurn.folder, (top) => {
      const place: SnapshotPlace = { ...ofTurn, folder: top, side: "before" };
      return Effect.flatMap(
        commitAtRef(place),
        Option.match({
          onNone: () => Effect.void,
          onSome: (commit) => dropRefAt(place, commit),
        }),
      );
    });

  const removeSnapshotsOf = (folder: string, sessionId: SessionId) =>
    inTheRepositoryOf(folder, (top) => removeRefsOf(top, sessionId)).pipe(
      Effect.tapError((failed) =>
        Effect.logWarning("The refs of a deleted Session's Snapshots stay.", failed),
      ),
    );

  return { captureFirst, captureSecond, secondStanding, removeFirst, removeSnapshotsOf };
};

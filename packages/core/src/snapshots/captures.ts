import { Clock, Duration, Effect, Fiber, Option, Semaphore } from "effect";
import type { Scope } from "effect";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { NoSnapshot, SnapshotTaken } from "../shapes.ts";
import type { SessionId, SnapshotOutcome } from "../shapes.ts";
import { commitAtRef, commitOf, dropRefAt, pointRefAt, removeRefsOf } from "./capture.ts";
import type { PlaceOfTurn, SnapshotPlace } from "./capture.ts";
import { GitFailed } from "./git.ts";
import { makeFirstSnapshotPauses } from "./timeouts.ts";

// A Turn waits for its first Snapshot 5 seconds at most, and a capture may finish in the
// background within a minute (#63).
const firstWaitsAtMost = Duration.seconds(5);
const captureRunsAtMost = Duration.minutes(1);

const physicalPathOf = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

// Git finds a repository from a folder by looking for `.git` in it and in each folder above it
// (https://git-scm.com/docs/git#Documentation/git.txt-GITCEILINGDIRECTORIES).
const topOfRepositoryAt = (folder: string): string | undefined => {
  let at = folder;
  while (!existsSync(at) && dirname(at) !== at) {
    at = dirname(at);
  }
  for (at = physicalPathOf(at); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) {
      return at;
    }
    if (dirname(at) === at) {
      return undefined;
    }
  }
};

type CaptureFailure = Effect.Error<ReturnType<typeof commitOf>>;

/** Why a capture failed that can go through when it is tried again. */
export type SnapshotNotTaken = Exclude<CaptureFailure, { readonly _tag: "NotARepository" }>;

const logFailure = (failure: CaptureFailure) =>
  failure._tag === "NotARepository"
    ? Effect.logDebug("No Snapshot: the folder is no Git repository.", failure)
    : Effect.logWarning("A Snapshot could not be captured.", failure);

const noSnapshotFor = (failure: CaptureFailure): NoSnapshot => {
  switch (failure._tag) {
    case "NotARepository":
      return new NoSnapshot({ reason: "notARepository" });
    case "GitFailed":
      return new NoSnapshot({ reason: failure.missing ? "gitMissing" : "failed" });
    case "IndexFileFailed":
      return new NoSnapshot({ reason: "failed" });
  }
};

const outcomeOf = (failure: CaptureFailure) =>
  Effect.as(logFailure(failure), Option.some<SnapshotOutcome>(noSnapshotFor(failure)));

const ranAMinute = new GitFailed({ args: [], missing: false, code: null, stderr: "Ran a minute." });

/**
 * When a capture's ref may be written, asked under its folder's permit: `begin` once its commit
 * is made, and `keep` once its ref is written; a ref `keep` refuses is removed again.
 */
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
      yield* restore(pointRefAt(place, commit)).pipe(
        Effect.onError(() => Effect.ignore(dropRefAt(place, commit))),
      );
      const taken = new SnapshotTaken({ commit });
      if (yield* publishing.keep(taken)) {
        return Option.some<SnapshotOutcome>(taken);
      }
      yield* dropRefAt(place, commit);
      return Option.none<SnapshotOutcome>();
    }),
  );

const secondStanding = (ofTurn: PlaceOfTurn) =>
  Effect.map(
    commitAtRef({ ...ofTurn, side: "after" }),
    Option.map((commit) => new SnapshotTaken({ commit })),
  );

/**
 * The captures of Working Folders and the removal of a deleted Session's refs, one at a time in
 * each folder, by its physical path; the captures a Turn gave up on run on in `background`.
 */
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
    after: Effect.Effect<void>,
  ): Effect.Effect<Option.Option<SnapshotOutcome>, CaptureFailure> =>
    Effect.andThen(
      after,
      permitFor(physical).withPermit(
        Effect.flatMap(commitOf(place, indexFolder), (commit) =>
          published(place, commit, publishing),
        ),
      ),
    ).pipe(
      Effect.timeoutOrElse({ duration: captureRunsAtMost, orElse: () => Effect.fail(ranAMinute) }),
    );

  const captureFirst = Effect.fnUntraced(function* (
    ofTurn: PlaceOfTurn,
    wanted: Effect.Effect<boolean>,
    after: Effect.Effect<void>,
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
      Effect.catch(captured(place, physical, publishing, after), outcomeOf),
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
    wanted: Effect.Effect<boolean>,
    keep: (taken: SnapshotTaken) => Effect.Effect<void>,
  ) =>
    captured(
      { ...ofTurn, side: "after" },
      physicalPathOf(ofTurn.folder),
      { begin: wanted, keep: (taken) => Effect.as(keep(taken), true) },
      Effect.void,
    ).pipe(
      Effect.catchTag("NotARepository", outcomeOf),
      Effect.catchIf((failure) => noSnapshotFor(failure).reason === "gitMissing", outcomeOf),
    );

  const removeSnapshotsOf = (folder: string, sessionId: SessionId) => {
    const there = topOfRepositoryAt(folder);
    return there === undefined
      ? Effect.void
      : permitFor(physicalPathOf(folder))
          .withPermit(removeRefsOf(there, sessionId))
          .pipe(
            Effect.timeoutOrElse({
              duration: Duration.minutes(1),
              orElse: () => Effect.fail(ranAMinute),
            }),
            Effect.tapError((failed) =>
              Effect.logWarning("The refs of a deleted Session's Snapshots stay.", failed),
            ),
          );
  };

  return { captureFirst, captureSecond, secondStanding, removeSnapshotsOf };
};

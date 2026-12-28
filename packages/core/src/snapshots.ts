import { Clock, Context, Duration, Effect, Fiber, Layer, Option, Semaphore } from "effect";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { ChangesUnavailable, NoSnapshot, SnapshotTaken } from "./shapes.ts";
import type {
  ChangedFile,
  SessionId,
  SnapshotOutcome,
  TurnChangeLines,
  TurnChanges,
  TurnId,
} from "./shapes.ts";
import { commitOf, pointRefAt, refOf, removeRefsOf } from "./snapshots/capture.ts";
import type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";
import { git, GitFailed } from "./snapshots/git.ts";
import { linesBetween } from "./snapshots/lines.ts";
import { changesBetween } from "./snapshots/list.ts";
import { makeTimeoutStreaks } from "./snapshots/timeouts.ts";

export type { SnapshotPlace, TurnSide } from "./snapshots/capture.ts";

const snapshotIndexFolder = "snapshot-indexes";

// A Turn waits for its first Snapshot 5 seconds at most, and a capture may finish in the
// background within a minute (#63).
const firstWaitsAtMost = Duration.seconds(5);
const captureRunsAtMost = Duration.minutes(1);

/** Whether a Turn's second Snapshot is worth capturing after its first came to `before`. */
export const secondIsWorthTrying = (
  before: SnapshotOutcome | null | undefined,
): before is SnapshotOutcome =>
  before !== null &&
  before !== undefined &&
  (before._tag === "SnapshotTaken" || before.reason === "failed");

const physicalPathOf = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

type CaptureFailure = Effect.Error<ReturnType<typeof commitOf>>;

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
     * Captures the Working Folder now, or tells why there is no Snapshot of it. A capture runs a
     * minute at most. A first Snapshot, of a Turn's side before, is waited for 5 seconds at
     * most, and longer only once its ref is being written; one not captured by then goes on in
     * the background and writes no ref, so that its objects are there for the next, and the
     * Turn has none. After two such timeouts in a row in one folder, no first Snapshot is tried
     * there for 5 minutes.
     */
    readonly capture: (place: SnapshotPlace) => Effect.Effect<SnapshotOutcome>;
    /**
     * Captures a second Snapshot as `capture` does, and writes its ref only while `wanted` holds
     * once the capture is done, under the folder's permit, which a removal of refs takes too;
     * none when it no longer did.
     */
    readonly captureWhile: (
      place: SnapshotPlace,
      wanted: Effect.Effect<boolean>,
    ) => Effect.Effect<Option.Option<SnapshotOutcome>>;
    /**
     * Removes the refs of the Session's Snapshots from the folder's repository, after the
     * captures in the folder that run or wait; one that fails goes to the log.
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
      Effect.gen(function* () {
        const background = yield* Effect.scope;
        const indexFolder = join(resolve(dataFolder), snapshotIndexFolder);
        const inOrder = new Map<string, Semaphore.Semaphore>();
        const streaks = makeTimeoutStreaks();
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
          mayPublish: Effect.Effect<boolean>,
        ): Effect.Effect<Option.Option<SnapshotOutcome>> =>
          permitFor(physical).withPermit(
            commitOf(place, indexFolder).pipe(
              Effect.timeoutOrElse({
                duration: captureRunsAtMost,
                orElse: () =>
                  Effect.fail(
                    new GitFailed({
                      args: [],
                      missing: false,
                      code: null,
                      stderr: "Ran a minute.",
                    }),
                  ),
              }),
              Effect.flatMap((commit) =>
                Effect.flatMap(mayPublish, (publish) =>
                  publish
                    ? Effect.as(
                        pointRefAt(place, commit),
                        Option.some(new SnapshotTaken({ commit })),
                      )
                    : Effect.succeedNone,
                ),
              ),
              Effect.tapError(logFailure),
              Effect.catch((error) => Effect.succeedSome(noSnapshotFor(error))),
            ),
          );

        const captureFirst = Effect.fnUntraced(function* (place: SnapshotPlace, physical: string) {
          if (streaks.paused(physical, yield* Clock.currentTimeMillis)) {
            yield* Effect.logInfo("No first Snapshot tried: the folder's last ones timed out.", {
              folder: place.folder,
            });
            return new NoSnapshot({ reason: "paused" });
          }
          let claim: "waiting" | "gaveUp" | "publishing" = "waiting";
          const publishing = Effect.sync(() => {
            if (claim === "waiting") {
              claim = "publishing";
            }
            return claim === "publishing";
          });
          const givenUp = Effect.sync(() => {
            if (claim === "waiting") {
              claim = "gaveUp";
            }
            return claim === "gaveUp";
          });
          const capturing = yield* Effect.forkIn(captured(place, physical, publishing), background);
          const waited = yield* Fiber.join(capturing).pipe(
            Effect.timeoutOption(firstWaitsAtMost),
            Effect.onInterrupt(() => Effect.asVoid(givenUp)),
          );
          const outcome = Option.isSome(waited)
            ? waited.value
            : (yield* givenUp)
              ? Option.none()
              : yield* Fiber.join(capturing);
          if (Option.isNone(outcome)) {
            streaks.timedOut(physical, yield* Clock.currentTimeMillis);
            yield* Effect.logWarning("The first Snapshot was not captured in time.", {
              folder: place.folder,
            });
            return new NoSnapshot({ reason: "timedOut" });
          }
          streaks.finished(physical);
          return outcome.value;
        });

        const captureOne = (place: SnapshotPlace): Effect.Effect<SnapshotOutcome> => {
          const physical = physicalPathOf(place.folder);
          return place.side === "before"
            ? captureFirst(place, physical)
            : Effect.map(captured(place, physical, Effect.succeed(true)), (outcome) =>
                Option.getOrElse(outcome, () => new NoSnapshot({ reason: "failed" })),
              );
        };

        const captureWhile = (place: SnapshotPlace, wanted: Effect.Effect<boolean>) =>
          captured(place, physicalPathOf(place.folder), wanted);

        const removeSnapshotsOf = (folder: string, sessionId: SessionId) =>
          permitFor(physicalPathOf(folder)).withPermit(
            removeRefsOf(folder, sessionId).pipe(
              Effect.catchTag("GitFailed", (failed) =>
                Effect.logWarning("The refs of a deleted Session's Snapshots stay.", failed),
              ),
            ),
          );

        return Snapshots.of({
          capture: captureOne,
          captureWhile,
          removeSnapshotsOf,
          changesBetween: listBetween,
          linesOf: linesOfTurn,
        });
      }),
    );
}

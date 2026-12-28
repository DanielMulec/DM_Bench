import { Effect, Option } from "effect";

import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";

/**
 * Captures the second Snapshot of each ended Turn that lacks it, as a Turn the Host's stop or a
 * crash cut, one Turn after another, and saves it with the Turn's list of changes as a change
 * of its Session. A Turn whose first capture found no repository, no Git or no time gets none.
 * When the Session is deleted meanwhile, its Snapshots' refs are removed once more, so that the
 * ref just written does not stay. It is run beside the Host from its start.
 */
export const catchUpSecondSnapshots = Effect.gen(function* () {
  const records = yield* SessionRecords;
  const projects = yield* Projects;
  const snapshots = yield* Snapshots;
  for (const awaiting of yield* records.awaitingSecondSnapshot) {
    const { sessionId, turnId } = awaiting;
    const { before } = awaiting.snapshots;
    const found = yield* projects.session(sessionId);
    if (!secondIsWorthTrying(before) || Option.isNone(found)) {
      continue;
    }
    const { folder } = found.value;
    const after = yield* snapshots.capture({ folder, sessionId, turnId, side: "after" });
    const changes =
      after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
        ? Option.getOrNull(yield* snapshots.changesBetween(folder, before, after))
        : null;
    if (!(yield* records.saveSecondSnapshot(awaiting, after, changes))) {
      yield* snapshots.removeSnapshotsOf(folder, sessionId);
    }
  }
});

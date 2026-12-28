import { Effect, Option } from "effect";

import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";

/**
 * Captures the second Snapshot of each Turn DM Bench's stop or a crash cut, which the Host's
 * start ended as cut, one Turn after another, and saves it with the Turn's list of changes as a change
 * of its Session. A Turn whose first capture found no repository, no Git or no time gets none,
 * and the ref of one is written only while its Session is there, in order with the removal of
 * a deleted Session's refs. It is run beside the Host from its start.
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
    const place = { folder, sessionId, turnId, side: "after" } as const;
    const stillThere = Effect.map(projects.session(sessionId), Option.isSome);
    const captured = yield* snapshots.capture(place, stillThere);
    if (Option.isNone(captured)) {
      continue;
    }
    const after = captured.value;
    const changes =
      after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
        ? Option.getOrNull(yield* snapshots.changesBetween(folder, before, after))
        : null;
    yield* records.saveSecondSnapshot(awaiting, after, changes);
  }
});

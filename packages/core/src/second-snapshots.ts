import { Effect, Option } from "effect";

import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";

/**
 * Captures and saves the second Snapshot and list of changes of each Turn a stop or crash cut,
 * one Turn after another. A Turn whose first capture found no repository, no Git or no time gets
 * none; a ref is written only while its Session is there, in order with the removal of its refs.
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

import { Effect, Option } from "effect";

import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import { ChangesUnavailable, SessionNotFound } from "./shapes.ts";
import type { SessionId, TurnId } from "./shapes.ts";
import { Snapshots } from "./snapshots.ts";

/**
 * Answers the list of a Turn's changes with the lines of each file it holds, between its two
 * Snapshots in its Session's Working Folder. A Turn the Session does not hold, and one without both
 * Snapshots or a list, has no changes available.
 */
export const makeChangeLines = Effect.gen(function* () {
  const projects = yield* Projects;
  const records = yield* SessionRecords;
  const snapshots = yield* Snapshots;
  return Effect.fnUntraced(function* (sessionId: SessionId, turnId: TurnId) {
    const found = yield* projects.session(sessionId);
    if (Option.isNone(found)) {
      return yield* new SessionNotFound({ sessionId });
    }
    const turn = Option.getOrUndefined(yield* records.turn(sessionId, turnId));
    const before = turn?.snapshots?.before;
    const after = turn?.snapshots?.after;
    const changes = turn?.changes;
    if (
      changes === null ||
      changes === undefined ||
      before?._tag !== "SnapshotTaken" ||
      after?._tag !== "SnapshotTaken"
    ) {
      return yield* new ChangesUnavailable({ turnId });
    }
    const { folder } = found.value;
    return yield* snapshots.linesOf({ folder, sessionId, turnId, before, after }, changes);
  });
});

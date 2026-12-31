import { Deferred, Effect, Schema } from "effect";

import { owedWorkKind } from "../host.ts";
import type { SessionId } from "../shapes.ts";
import { inDatabase } from "./client-requests.ts";

/**
 * A Module's kind of owed work whose pieces wait until the test lets them go. `hold` has a Session's
 * list stand still behind such a piece, which the next work saved wakes.
 */
export const heldList = (name = "held", besideTheRest = false) => {
  const goesOn = Deferred.makeUnsafe<void>();
  let begun = false;
  const kind = owedWorkKind({
    name,
    atHostStart: "cancelled",
    besideTheRest,
    piece: Schema.Struct({}),
    carryOut: () =>
      Effect.suspend(() => {
        begun = true;
        return Deferred.await(goesOn);
      }),
  });
  return {
    kind,
    hold: (dataFolder: string, sessionId: SessionId) => {
      const { saved } = kind.owes({});
      inDatabase(dataFolder, (db) =>
        db
          .prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)")
          .run(sessionId, name, saved),
      );
    },
    begun: () => begun,
    letGo: Deferred.succeed(goesOn, undefined),
  };
};

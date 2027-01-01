import { Effect } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";
import type { StartedTurn } from "../started-turn.ts";

type PermissionModeTaken = Extract<HarnessReport, { readonly _tag: "PermissionModeTaken" }>;

export const takeTheMode = (
  turn: { pendingModeRequest: SessionItemId | null; readonly started: StartedTurn },
  runs: boolean,
  report: PermissionModeTaken,
  otherwise: (report: PermissionModeTaken) => Effect.Effect<void>,
): Effect.Effect<void> => {
  if (runs && turn.pendingModeRequest === report.request) {
    turn.pendingModeRequest = null;
    return turn.started.runsIn(report.permissionMode);
  }
  return runs && turn.started.permissionMode() === report.permissionMode
    ? Effect.void
    : otherwise(report);
};

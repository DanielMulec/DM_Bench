import { Effect } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import type { SessionItemId } from "../shapes.ts";
import type { StartedTurn } from "../started-turn.ts";

type PermissionModeTaken = Extract<HarnessReport, { readonly _tag: "PermissionModeTaken" }>;

/**
 * What the running Turn does with the Harness's word that it took a Permission Mode: it runs in it
 * when it waits for that plan approval's mode, and does nothing when it runs in it already; a word
 * not its own, as one late for a Turn before it, goes to `otherwise` (#94).
 */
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

/**
 * The session view's state half: what it holds of the open Session, in Effect atoms and
 * with no React, so that another interface uses it as it is.
 */
export { makeSessionAtoms, turnRunning } from "./client/session-atoms.ts";
export type {
  ConnectionFailure,
  NotAnswered,
  NotChanged,
  NotSent,
} from "./client/session-atoms.ts";
export {
  isDecision,
  shownSession,
  subagentTask,
  turnEnded,
  waitingRequests,
  workedFor,
} from "./client/shown-session.ts";
export type { KeptItem, ShownEntry, ShownTurn, WorkRow } from "./client/shown-session.ts";

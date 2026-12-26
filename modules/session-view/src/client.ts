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
  SettingsChange,
} from "./client/session-atoms.ts";
export {
  shownSession,
  subagentTask,
  turnEnded,
  waitingRequest,
  workedFor,
} from "./client/shown-session.ts";
export type { ShownEntry, ShownTurn, WorkRow } from "./client/shown-session.ts";

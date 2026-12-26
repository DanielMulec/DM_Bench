/**
 * The session view's state half: what it holds of the open Session, in Effect atoms and
 * with no React, so that another interface uses it as it is.
 */
export { makeSessionAtoms, turnRunning } from "./client/session-atoms.ts";
export type { ConnectionFailure, NotSent, SessionAtoms } from "./client/session-atoms.ts";
export { shownSession, turnEnded, workedFor } from "./client/shown-session.ts";
export type {
  PendingMessage,
  ShownEntry,
  ShownMessage,
  ShownTurn,
  WorkRow,
} from "./client/shown-session.ts";

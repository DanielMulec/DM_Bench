/**
 * The session view's state half: what it holds of the open Session, in Effect atoms and
 * with no React, so that another interface uses it as it is.
 */
export { makeSessionAtoms, shownItems, turnRunning } from "./client/session-atoms.ts";
export type { NotSent, PendingMessage, SessionAtoms, ShownItem } from "./client/session-atoms.ts";

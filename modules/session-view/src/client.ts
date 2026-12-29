/**
 * The session view's state half, in Effect atoms and with no React, for every interface
 * (ADRs 0009 and 0012).
 */
export { refusedWithoutImages, storedImagesOf } from "./client/attached-images.ts";
export type {
  AttachedImage,
  FileRefusal,
  NotStored,
  RefusedFile,
} from "./client/attached-images.ts";
export { makeSessionAtoms, openTurnOf, turnRunning } from "./client/session-atoms.ts";
export type {
  ConnectionFailure,
  NotAnswered,
  NotChanged,
  NotSent,
  PanelAt,
  PanelOpening,
  SessionAtoms,
} from "./client/session-atoms.ts";
export {
  isAllowedForSession,
  isDecision,
  openTaskOf,
  openTasksOf,
  shownSession,
  subagentTask,
  todoListOf,
  turnEnded,
  waitingRequests,
  workedFor,
} from "./client/shown-session.ts";
export type { KeptItem, OpenTask, ShownEntry, ShownTurn, WorkRow } from "./client/shown-session.ts";

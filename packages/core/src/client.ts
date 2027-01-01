/**
 * The Client half of the Core, in Effect and with no React, for every interface (ADRs 0009 and
 * 0012).
 */
export { askAgainOnceBack } from "./client/asking-again.ts";
export { connectToHost, linkToHost, whileConnectionLost } from "./client/connection.ts";
export type { HostClient } from "./client/connection.ts";
export { hostImagesOf } from "./client/images.ts";
export type { ImageFailure } from "./client/images.ts";
export { folderNameOf, heldProject, listedProjects, sessionKey } from "./client/held.ts";
export type { Held, HeldProject, HeldSession, ListedProject, SessionRef } from "./client/held.ts";
export { markOf } from "./client/marks.ts";
export type { Mark } from "./client/marks.ts";
export { addressOf } from "./client/page-address.ts";
export { followSession } from "./client/session-record.ts";
export type { HeldRecord } from "./client/session-record.ts";
export { isSystemNotification, shellChannelName } from "./client/shell.ts";
export type { ShellChannel, SystemNotification } from "./client/shell.ts";
export {
  editDraftOf,
  editedIn,
  sameDraft,
  messageBoxDraft,
  nothingUnsent,
  withHandedBack,
} from "./client/unsent/draft.ts";
export type { DraftRef, UnsentDraft } from "./client/unsent/draft.ts";
export { WindowClient } from "./client/window.ts";
export { connecting, openSession, seenSession } from "./client/window-state.ts";
export type { OpenSession, Problem, SettingsAt, WindowState } from "./client/window-state.ts";
export { makeWindowAtoms, windowInPage } from "./client/window-atoms.ts";
export type { WindowAtoms } from "./client/window-atoms.ts";

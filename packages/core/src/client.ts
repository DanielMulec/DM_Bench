/**
 * The Client half of the Core: the connection to a Host and the Client's state, in Effect
 * and with no React, so that every interface uses them as they are.
 */
export { connectToHost } from "./client/connection.ts";
export type { HostClient } from "./client/connection.ts";
export { folderNameOf, listedProjects, sessionKey } from "./client/held.ts";
export type { HeldSession, ListedProject, SessionRef } from "./client/held.ts";
export { markOf } from "./client/marks.ts";
export type { Mark } from "./client/marks.ts";
export { addressOf } from "./client/page-address.ts";
export { followSession } from "./client/session-record.ts";
export type { HeldRecord } from "./client/session-record.ts";
export { isSystemNotification, shellChannelName } from "./client/shell.ts";
export type { ShellChannel, SystemNotification } from "./client/shell.ts";
export { WindowClient } from "./client/window.ts";
export { connecting, openSession, seenSession } from "./client/window-state.ts";
export type { OpenSession, Problem, WindowState } from "./client/window-state.ts";
export { makeWindowAtoms, windowInPage } from "./client/window-atoms.ts";
export type { WindowAtoms } from "./client/window-atoms.ts";

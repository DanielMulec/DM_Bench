/**
 * The Client half of the Core: the connection to a Host and the Client's state, in Effect
 * and with no React, so that every interface uses them as they are.
 */
export { connectToHost } from "./client/connection.ts";
export type { HostAddress, HostClient } from "./client/connection.ts";
export { sessionKey } from "./client/held.ts";
export type { HeldProject, HeldSession, ProjectRef, SessionRef } from "./client/held.ts";
export { PageAddress } from "./client/page-address.ts";
export { followSession } from "./client/session-record.ts";
export type { HeldRecord } from "./client/session-record.ts";
export { NoShellChannel, Shell, ShellFailed, shellChannelName } from "./client/shell.ts";
export type { ShellChannel } from "./client/shell.ts";
export { connecting, openSession, WindowClient } from "./client/window.ts";
export type { Connected, OpenSession, Problem, WindowState } from "./client/window.ts";
export { makeWindowAtoms, windowInPage } from "./client/window-atoms.ts";
export type { WindowAtoms } from "./client/window-atoms.ts";

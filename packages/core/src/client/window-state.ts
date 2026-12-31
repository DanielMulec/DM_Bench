import { Option } from "effect";

import type { HarnessDescription, HostId, RenameRefusal } from "../shapes.ts";
import { heldProject, heldSession, latestSession, sessionKey } from "./held.ts";
import type { Held, HeldProject, HeldSession, ProjectRef, SessionRef } from "./held.ts";

/**
 * Why the Window cannot reach its Host, or why what the user asked for did not happen. The
 * frame says it in the interface's own words, with the detail as it was reported.
 */
export type Problem =
  | { readonly _tag: "NoShellChannel" }
  | { readonly _tag: "ShellFailed"; readonly detail: string }
  | { readonly _tag: "HostRefused"; readonly detail: string }
  | { readonly _tag: "RequestIdUsed" }
  | { readonly _tag: "ProjectGone" }
  | { readonly _tag: "RenameRefused"; readonly reason: RenameRefusal }
  | { readonly _tag: "NotCopied" }
  | { readonly _tag: "HostUnreachable"; readonly detail: string };

export type SettingsAt =
  | { readonly _tag: "Bench" }
  | { readonly _tag: "Project"; readonly project: ProjectRef };

export type WindowState =
  | { readonly _tag: "Connecting" }
  | { readonly _tag: "Unreachable"; readonly problem: Problem }
  | {
      readonly _tag: "Connected";
      readonly hostId: HostId;
      /** The Harness that sending a message reaches, or null when the Host has none. */
      readonly harness: HarnessDescription | null;
      readonly held: Held;
      readonly open: Option.Option<SessionRef>;
      /**
       * Where the Settings page is open in place of the open Session's view, or none; opening a
       * Session closes it, and a reload does not keep it.
       */
      readonly settings: Option.Option<SettingsAt>;
      /** Why the last thing the user asked for did not happen. */
      readonly refusal: Option.Option<Problem>;
    };

export const connecting: WindowState = { _tag: "Connecting" };

export interface OpenSession {
  readonly session: HeldSession;
  readonly project: HeldProject;
}

/**
 * The Session the user sees now: the open one, while the Window is visible and in front and the
 * Settings page is not open in its place.
 */
export const seenSession = (state: WindowState, inFront: boolean): Option.Option<SessionRef> =>
  inFront && state._tag === "Connected" && Option.isNone(state.settings)
    ? state.open
    : Option.none();

export const sameOpen = (a: Option.Option<SessionRef>, b: Option.Option<SessionRef>): boolean =>
  Option.isSome(a) && Option.isSome(b)
    ? sessionKey(a.value) === sessionKey(b.value)
    : Option.isNone(a) && Option.isNone(b);

/**
 * The Session the Window opens at start: the first of those named, in their order, that the
 * list holds; else the one of the Host with the newest activity; else none.
 */
export const openAtStart = (
  held: Held,
  hostId: HostId,
  named: ReadonlyArray<SessionRef>,
): Option.Option<SessionRef> =>
  Option.fromUndefinedOr(named.find((ref) => Option.isSome(heldSession(held, ref)))).pipe(
    Option.orElse(() => Option.map(latestSession(held, hostId), (session) => session.ref)),
  );

export const openSession = (state: WindowState): Option.Option<OpenSession> => {
  if (state._tag !== "Connected") {
    return Option.none();
  }
  return Option.flatMap(state.open, (ref) =>
    Option.flatMap(heldSession(state.held, ref), (session) =>
      Option.map(heldProject(state.held, session.project), (project) => ({ session, project })),
    ),
  );
};

/** What the Shell's channel, the Host and the connection fail with. */
export type Failure =
  | { readonly _tag: "NoShellChannel" }
  | { readonly _tag: "ShellFailed"; readonly detail: string }
  | { readonly _tag: "FolderRefused" | "AccessRefused" | "RequestIdUsed"; readonly message: string }
  | { readonly _tag: "RenameRefused"; readonly reason: RenameRefusal }
  | { readonly _tag: "ProjectNotFound" }
  | { readonly _tag: "RpcClientError"; readonly message: string };

export const problemOf = (failure: Failure): Problem => {
  switch (failure._tag) {
    case "NoShellChannel":
      return { _tag: "NoShellChannel" };
    case "ProjectNotFound":
      return { _tag: "ProjectGone" };
    case "ShellFailed":
      return { _tag: "ShellFailed", detail: failure.detail };
    case "RenameRefused":
      return { _tag: "RenameRefused", reason: failure.reason };
    case "FolderRefused":
    case "AccessRefused":
      return { _tag: "HostRefused", detail: failure.message };
    case "RequestIdUsed":
      return { _tag: "RequestIdUsed" };
    case "RpcClientError":
      return { _tag: "HostUnreachable", detail: failure.message };
  }
};
